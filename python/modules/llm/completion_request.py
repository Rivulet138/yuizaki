"""Non-streaming completion request lifecycle.

Dependencies are read through the client facade to preserve its patch interfaces.
"""

from typing import Any


async def complete_chat_request(
    self,
    messages: list[dict[str, Any]],
    *,
    max_output_tokens: int | None = None,
    pet_control_context: dict[str, Any] | None = None,
    tools: list[dict[str, Any]] | None = None,
    model: str | None = None,
    temperature: float | None = None,
    top_p: float | None = None,
    top_k: int | None = None,
    min_p: float | None = None,
    frequency_penalty: float | None = None,
    presence_penalty: float | None = None,
    repetition_penalty: float | None = None,
    reasoning_effort: str | None = None,
    thinking: str | None = None,
) -> dict[str, Any]:
    from . import client as _client

    if not self._http:
        raise RuntimeError("LLM client not connected")

    headers = _client.build_llm_auth_headers(self.api_key, self.provider)
    claude_provider = _client.is_claude_provider(self.provider)
    native_gemini = (
        _client.llm_protocol(self.provider, self.base_url) == "gemini-generate-content"
    )

    body: dict[str, Any] = {
        "model": self.model,
        "stream": False,
    }
    _client._apply_config_generation_defaults(body)
    _client._apply_generation_options(
        body,
        model=model,
        provider=self.provider,
        temperature=temperature,
        top_p=top_p,
        top_k=top_k,
        min_p=min_p,
        frequency_penalty=frequency_penalty,
        presence_penalty=presence_penalty,
        repetition_penalty=repetition_penalty,
        reasoning_effort=reasoning_effort,
        thinking=thinking,
    )
    selected_model = str(model or self.model or "").strip()
    effective_output_tokens = _client._effective_model_budget(
        selected_model,
        max_output_tokens,
        int(
            self.profile_settings.get("default_max_output_tokens")
            or _client.config.llm.default_max_output_tokens
        ),
        "max_output_tokens",
        provider=self.provider,
    )
    output_token_field = _client.resolve_generation_capabilities(
        self.provider, body["model"]
    )["outputTokenField"]
    body[output_token_field] = effective_output_tokens
    if not claude_provider and not native_gemini:
        _client._apply_pet_control_response_format(body, pet_control_context)
    request_tools = bool(tools) and self._tool_calls_supported is not False
    if request_tools:
        body["tools"] = tools
        body["tool_choice"] = "auto"

    # Apply the same context governance as the streaming lane. Without
    # this, a non-streaming turn could exceed the model window and fail
    # the request outright instead of degrading gracefully.
    context_max_tokens = _client._effective_model_budget(
        selected_model,
        None,
        int(
            self.profile_settings.get("context_max_tokens")
            or _client.config.llm.context_max_tokens
        ),
        "context_window_tokens",
        provider=self.provider,
    )
    estimator = _client.TokenEstimator()
    tool_schema_tokens = 0
    if request_tools:
        try:
            tool_schema_tokens = estimator.count_text(
                _client.json.dumps(tools, ensure_ascii=False, separators=(",", ":"))
            )
        except (TypeError, ValueError):
            tool_schema_tokens = 0
    pet_prompt_tokens = 0
    if pet_control_context:
        try:
            pet_prompt_tokens = estimator.count_text(
                _client.json.dumps(
                    _client.merge_messages_with_pet_control_prompt([], pet_control_context),
                    ensure_ascii=False,
                    separators=(",", ":"),
                )
            )
        except (TypeError, ValueError):
            pet_prompt_tokens = 0
    # Tool schemas cannot be truncated. If they leave no usable dialog
    # budget, degrade to a text-only turn instead of sending a guaranteed
    # over-window request.
    if (
        request_tools
        and context_max_tokens
        - effective_output_tokens
        - pet_prompt_tokens
        - tool_schema_tokens
        < 256
    ):
        _client.logger.warning(
            "Dropping %d tool schema(s): they do not fit the %d token context window",
            len(tools or []),
            context_max_tokens,
        )
        request_tools = False
        tool_schema_tokens = 0
        body.pop("tools", None)
        body.pop("tool_choice", None)
    windowed_messages, _stats = _client.build_and_truncate_layered_context(
        messages=messages,
        max_context_tokens=context_max_tokens,
        reserved_output_tokens=effective_output_tokens
        + tool_schema_tokens
        + pet_prompt_tokens,
    )
    body["messages"] = _client.merge_messages_with_pet_control_prompt(
        windowed_messages, pet_control_context
    )

    url = _client.llm_request_url(
        self.base_url, self.provider, model=str(body.get("model") or self.model)
    )
    sent_body: dict[str, Any] = body
    active_body: dict[str, Any] = body
    compat_retry_attempts = 0
    tool_retry_used = False
    while True:
        try:
            request_payload = (
                _client._messages_to_claude_payload(active_body)
                if claude_provider
                else _client._messages_to_gemini_payload(active_body)
                if native_gemini
                else active_body
            )
            resp = await self._http.post(url, json=request_payload, headers=headers)
            resp.raise_for_status()
            sent_body = active_body
            if request_tools and "tools" in active_body:
                self._tool_calls_supported = True
            break
        except _client.httpx.HTTPStatusError as exc:
            body_text = _client._safe_response_excerpt(exc.response, secrets=[self.api_key])
            fallback_body: dict[str, Any] | None = None
            if (
                not native_gemini
                and compat_retry_attempts < _client._GENERATION_COMPAT_MAX_RETRIES
                and exc.response.status_code in {400, 422}
            ):
                fallback_body = (
                    _client._structured_output_compat_retry_body(active_body, body_text)
                    or _client._generation_compat_retry_body(active_body, body_text)
                    or _client._multimodal_compat_retry_body(active_body, body_text)
                )
                if fallback_body is not None:
                    compat_retry_attempts += 1
            if (
                fallback_body is None
                and request_tools
                and not tool_retry_used
                and "tools" in active_body
                and exc.response.status_code in {400, 422}
            ):
                _client.logger.warning(
                    "LLM tool-call request was rejected with HTTP %d, retrying without tools: %s",
                    exc.response.status_code,
                    _client.redact_error_text(body_text, limit=500),
                )
                self._tool_calls_supported = False
                fallback_body = dict(active_body)
                fallback_body.pop("tools", None)
                fallback_body.pop("tool_choice", None)
                tool_retry_used = True
            if fallback_body is None:
                _client._raise_llm_http_error(exc, context="LLM chat")
            active_body = fallback_body
    raw_data = resp.json()
    data = (
        _client._claude_response_to_chat_completion(raw_data)
        if claude_provider
        else _client._gemini_response_to_chat_completion(raw_data)
        if native_gemini
        else raw_data
    )

    if not claude_provider and _client._should_retry_empty_reasoning_response(
        data, effective_output_tokens
    ):
        retry_body = dict(sent_body)
        retry_token_field = (
            "max_completion_tokens"
            if "max_completion_tokens" in retry_body
            else "max_tokens"
        )
        retry_body[retry_token_field] = _client._EMPTY_REASONING_RETRY_MIN_TOKENS
        _client.logger.info(
            "LLM returned only reasoning content with max_tokens=%s; retrying with max_tokens=%s",
            effective_output_tokens,
            _client._EMPTY_REASONING_RETRY_MIN_TOKENS,
        )
        try:
            retry_payload = (
                _client._messages_to_gemini_payload(retry_body)
                if native_gemini
                else retry_body
            )
            resp = await self._http.post(url, json=retry_payload, headers=headers)
            resp.raise_for_status()
        except _client.httpx.HTTPStatusError as retry_exc:
            _client._raise_llm_http_error(
                retry_exc, context="LLM empty-reasoning retry chat"
            )
        raw_data = resp.json()
        data = (
            _client._gemini_response_to_chat_completion(raw_data)
            if native_gemini
            else raw_data
        )

    choices = data.get("choices") or []
    if not choices:
        return {
            "reply": "",
            "tool_calls": [],
            "pet_control": None,
            "reasoning_content": "",
        }

    message = choices[0].get("message") or {}
    content = str(message.get("content") or "").strip()
    tool_calls = message.get("tool_calls") or []
    reasoning_content = str(
        message.get("reasoning_content") or message.get("reasoning") or ""
    )
    final_reply, pet_control = _client.extract_pet_control_payload(content)
    pet_control = _client.filter_pet_control_payload(pet_control, pet_control_context)

    return {
        "reply": final_reply,
        "tool_calls": tool_calls,
        "pet_control": pet_control,
        "reasoning_content": reasoning_content,
        "raw": data,
        "usage": data.get("usage") or {},
    }
