"""Streaming tool-call request lifecycle.

Dependencies are read through the client facade to preserve its patch interfaces.
"""

from typing import Any


async def stream_chat_with_tools_request(
    self,
    messages: list[dict[str, Any]],
    *,
    tools: list[dict[str, Any]] | None = None,
    on_delta: Any = None,
    **kwargs: Any,
) -> dict[str, Any]:
    from . import client as _client

    if not self.streaming_tool_calls_supported:
        options = {
            key: value
            for key, value in kwargs.items()
            if key
            in {
                "max_output_tokens",
                "pet_control_context",
                "model",
                "temperature",
                "top_p",
                "top_k",
                "min_p",
                "frequency_penalty",
                "presence_penalty",
                "repetition_penalty",
                "reasoning_effort",
                "thinking",
            }
        }
        return await self._complete_chat(messages, tools=tools, **options)
    if self._http is None:
        raise RuntimeError("LLM client not connected")
    model = str(kwargs.get("model") or self.model)
    body: dict[str, Any] = {"model": model, "stream": True}
    _client._apply_config_generation_defaults(body)
    generation_options = {
        key: value
        for key, value in kwargs.items()
        if key
        in {
            "temperature",
            "top_p",
            "top_k",
            "min_p",
            "frequency_penalty",
            "presence_penalty",
            "repetition_penalty",
            "reasoning_effort",
            "thinking",
        }
    }
    _client._apply_generation_options(body, provider=self.provider, **generation_options)
    output_tokens = _client._effective_model_budget(
        model,
        kwargs.get("max_output_tokens"),
        int(
            self.profile_settings.get("default_max_output_tokens")
            or _client.config.llm.default_max_output_tokens
        ),
        "max_output_tokens",
        provider=self.provider,
    )
    body[
        _client.resolve_generation_capabilities(self.provider, model)["outputTokenField"]
    ] = output_tokens
    pet_context = kwargs.get("pet_control_context")
    schema_tokens = _client.TokenEstimator().count_text(
        _client.json.dumps(tools or [], ensure_ascii=False)
    )
    contract_tokens = (
        _client.TokenEstimator().count_text(
            _client.json.dumps(
                _client.merge_messages_with_pet_control_prompt([], pet_context),
                ensure_ascii=False,
            )
        )
        if pet_context
        else 0
    )
    context_tokens = _client._effective_model_budget(
        model,
        None,
        int(
            self.profile_settings.get("context_max_tokens")
            or _client.config.llm.context_max_tokens
        ),
        "context_window_tokens",
        provider=self.provider,
    )
    if (
        tools
        and context_tokens - output_tokens - schema_tokens - contract_tokens < 256
    ):
        tools = None
        schema_tokens = 0
    windowed, _stats = _client.build_and_truncate_layered_context(
        messages=messages,
        max_context_tokens=context_tokens,
        reserved_output_tokens=output_tokens + schema_tokens + contract_tokens,
    )
    pet_context = kwargs.get("pet_control_context")
    body["messages"] = _client.merge_messages_with_pet_control_prompt(windowed, pet_context)
    _client._apply_pet_control_response_format(body, pet_context)
    if tools and self._tool_calls_supported is not False:
        body["tools"] = tools
        body["tool_choice"] = "auto"
    parts: list[str] = []
    reasoning: list[str] = []
    calls: dict[int, dict[str, Any]] = {}
    usage: dict[str, Any] = {}
    decoder = _client.IncrementalJsonReplyDecoder() if pet_context else None
    output_started = False
    emitted_parts: list[str] = []
    finished = False
    compat_retries = 0
    while True:
        try:
            async with self._http.stream(
                "POST",
                _client.llm_chat_url(self.base_url, self.provider),
                json=body,
                headers=_client.build_llm_auth_headers(self.api_key, self.provider),
            ) as response:
                if response.is_error:
                    await response.aread()
                response.raise_for_status()
                async for line in response.aiter_lines():
                    if line.strip() == "data: [DONE]":
                        finished = True
                        break
                    data = _client._parse_sse_data(line)
                    if data is None:
                        continue
                    chunk = _client.json.loads(data)
                    if chunk.get("error"):
                        error_payload = chunk["error"]
                        error_text = (
                            error_payload.get("message")
                            if isinstance(error_payload, dict)
                            else error_payload
                        )
                        error_message = _client.redact_error_text(
                            str(error_text or "unknown"), secrets=[self.api_key]
                        )
                        raise RuntimeError(f"上游模型请求失败 {error_message}")
                    if isinstance(chunk.get("usage"), dict):
                        usage = chunk["usage"]
                    choices = chunk.get("choices") or []
                    if not choices:
                        continue
                    choice = choices[0]
                    if choice.get("finish_reason"):
                        finished = True
                    delta = choice.get("delta") or {}
                    content = delta.get("content")
                    if isinstance(content, str) and content:
                        parts.append(content)
                        visible = decoder.feed(content) if decoder else content
                        if visible and callable(on_delta):
                            output_started = True
                            emitted_parts.append(visible)
                            await on_delta(visible)
                    reasoning.append(
                        str(
                            delta.get("reasoning_content")
                            or delta.get("reasoning")
                            or ""
                        )
                    )
                    for fragment in delta.get("tool_calls") or []:
                        call_index = fragment.get("index", 0)
                        call = calls.setdefault(
                            call_index,
                            {
                                "id": "",
                                "type": "function",
                                "function": {"name": "", "arguments": ""},
                            },
                        )
                        if fragment.get("id"):
                            call["id"] = str(fragment["id"])
                        function = fragment.get("function") or {}
                        call["function"]["name"] += str(function.get("name") or "")
                        call["function"]["arguments"] += str(
                            function.get("arguments") or ""
                        )
            if not finished:
                raise RuntimeError("模型流在完成标记之前中断")
            break
        except _client.httpx.HTTPStatusError as exc:
            text = _client._safe_response_excerpt(exc.response, secrets=[self.api_key])
            retry_body = None
            if (
                not output_started
                and compat_retries < _client._GENERATION_COMPAT_MAX_RETRIES
                and exc.response.status_code in {400, 422}
            ):
                retry_body = (
                    _client._structured_output_compat_retry_body(body, text)
                    or _client._generation_compat_retry_body(body, text)
                    or _client._multimodal_compat_retry_body(body, text)
                )
                if (
                    retry_body is None
                    and "tools" in body
                    and any(
                        marker in text.lower()
                        for marker in ("tools", "tool_choice", "function calling")
                    )
                ):
                    retry_body = dict(body)
                    retry_body.pop("tools", None)
                    retry_body.pop("tool_choice", None)
                    self._tool_calls_supported = False
            if retry_body is None:
                exc.output_started = output_started
                raise
            body = retry_body
            compat_retries += 1
        except Exception as exc:
            exc.output_started = output_started
            raise
    reply, pet_control = _client.extract_pet_control_payload("".join(parts))
    pet_control = _client.filter_pet_control_payload(pet_control, pet_context)
    emitted = "".join(emitted_parts)
    if (
        callable(on_delta)
        and reply.startswith(emitted)
        and len(reply) > len(emitted)
    ):
        await on_delta(reply[len(emitted) :])
        output_started = True
    for call in calls.values():
        if not call["id"] or not call["function"]["name"]:
            raise RuntimeError("模型返回了不完整的工具调用")
    return {
        "reply": reply,
        "tool_calls": [calls[index] for index in sorted(calls)],
        "pet_control": pet_control,
        "reasoning_content": "".join(reasoning),
        "usage": usage,
        "_reply_streamed": output_started,
    }
