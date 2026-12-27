"""
LLM client module for streaming chat completions.
Handles OpenAI-compatible API calls with token streaming.
"""

import asyncio
import json
import logging
import re
import time
from collections.abc import Iterable
from typing import Any, NoReturn

import httpx

from ..core.config import config
from ..core.state import Generation, GenerationManager
from ..pet_control import (
    IncrementalJsonReplyDecoder,
    build_pet_control_response_format,  # noqa: F401
    extract_pet_control_payload,
    filter_pet_control_payload,
    merge_messages_with_pet_control_prompt,
)
from ..system.voice_diagnostics import VoiceDiagnostics
from .capabilities import get_model_limits
from .completion_request import complete_chat_request
from .context_window import (
    TokenEstimator,  # noqa: F401 - retained client patch interface
    build_and_truncate_layered_context,
    message_content_to_text,  # noqa: F401
)
from .generation_parameters import resolve_generation_capabilities
from .generation_request import (  # noqa: F401
    _EMPTY_REASONING_RETRY_MIN_TOKENS,
    _apply_config_generation_defaults,
    _apply_generation_options,
    _apply_optional_generation_number,
    _clean_model_override,
    _clean_reasoning_effort,
    _clean_thinking_mode,
    _effective_model_budget,
    _should_retry_empty_reasoning_response,
)
from .provider_helpers import (  # noqa: F401
    _claude_response_to_chat_completion,
    _claude_text_from_response,
    _gemini_response_to_chat_completion,
    _iter_claude_text_deltas,
    _iter_gemini_text_deltas,
    _message_content_to_claude_content,
    _message_content_to_gemini_parts,
    _messages_to_claude_payload,
    _messages_to_gemini_payload,
    _openai_block_to_gemini_part,
    _openai_image_url_to_claude_block,
    _parse_sse_data,
)
from .providers import (
    LlmCredentialError,
    build_llm_auth_headers,
    is_claude_provider,
    llm_chat_url,
    llm_models_url,
    llm_protocol,
    llm_request_url,
    normalize_llm_base_url,
    normalize_llm_provider,
)
from .request_compat import (  # noqa: F401
    _GENERATION_COMPAT_MAX_RETRIES,
    _GENERIC_GENERATION_FIELD_MARKERS,
    _OPTIONAL_GENERATION_FIELDS,
    _SECRET_TEXT_PATTERNS,
    _STRUCTURED_OUTPUT_FIELD_MARKERS,
    _UNSUPPORTED_FIELD_MARKERS,
    _UNSUPPORTED_MULTIMODAL_MARKERS,
    _apply_pet_control_response_format,
    _content_has_multimodal_blocks,
    _generation_compat_retry_body,
    _looks_like_generic_generation_field_error,
    _looks_like_unsupported_field_error,
    _looks_like_unsupported_multimodal_error,
    _mentions_field,
    _messages_have_multimodal_blocks,
    _multimodal_compat_retry_body,
    _strip_multimodal_content,
    _structured_output_compat_retry_body,
    redact_error_text,
)
from .summary_operations import (  # noqa: F401 - retained client patch interface
    _build_quality_score_messages,
    _build_summary_rewrite_messages,
    _rewrite_summary_with_llm,
    _score_summary_with_llm,
)
from .tool_stream import stream_chat_with_tools_request

logger = logging.getLogger("yuizaki.llm")

_PRECONNECT_COOLDOWN_SECONDS = 30.0
_PRECONNECT_TIMEOUT_SECONDS = 3.0


def normalize_openai_base_url(base_url: str) -> str:
    return normalize_llm_base_url(base_url, "custom")


def _response_excerpt(response: httpx.Response) -> str:
    try:
        return response.text if response.text else ""
    except httpx.ResponseNotRead:
        return "<stream response body not read>"


def _safe_response_excerpt(response: httpx.Response, limit: int = 500, secrets: Iterable[str] = ()) -> str:
    request_secrets: list[str] = []
    request = response.request
    for name in ("authorization", "x-api-key", "x-goog-api-key"):
        value = request.headers.get(name)
        if value:
            request_secrets.append(value.removeprefix("Bearer "))
    return redact_error_text(_response_excerpt(response), limit=limit, secrets=[*secrets, *request_secrets])


def _raise_llm_http_error(exc: httpx.HTTPStatusError, *, context: str) -> NoReturn:
    body_text = _safe_response_excerpt(exc.response)
    logger.error(
        "%s HTTP %d: %s",
        context,
        exc.response.status_code,
        body_text,
    )
    raise RuntimeError(f"LLM API {exc.response.status_code}: {body_text}") from exc


def extract_model_ids(payload: Any) -> list[str]:
    if isinstance(payload, dict):
        raw_models = payload.get("data")
        if not isinstance(raw_models, list):
            raw_models = payload.get("models")
    else:
        raw_models = payload
    if not isinstance(raw_models, list):
        return []

    ids: list[str] = []
    seen: set[str] = set()
    for item in raw_models:
        model_id = ""
        if isinstance(item, dict):
            model_id = str(item.get("id") or item.get("name") or "").strip()
        elif isinstance(item, str):
            model_id = item.strip()
        if model_id and model_id not in seen:
            seen.add(model_id)
            ids.append(model_id)
    return ids


async def fetch_available_models(base_url: str, api_key: str = "", timeout: float = 30.0, provider: str = "custom") -> list[str]:
    provider = normalize_llm_provider(provider, base_url)
    endpoint = normalize_llm_base_url(base_url, provider)
    if not endpoint:
        raise ValueError("LLM Base URL is required")
    # Validate the credential before constructing the HTTP client. Building a
    # client can read proxy environment variables and raise an unrelated URL
    # error, which previously masked the intended credential error.
    headers = build_llm_auth_headers(api_key, provider)
    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.get(llm_models_url(endpoint, provider), headers=headers)
        resp.raise_for_status()
        return extract_model_ids(resp.json())



async def _safe_send(ws: Any, gen: Generation, msg: dict[str, object]) -> None:
    """Send message to WebSocket, respecting cancellation."""
    if gen.invalidated or gen.cancel.is_set():
        return
    try:
        await ws.send_json(msg)
    except (ConnectionError, OSError, RuntimeError) as e:
        logger.warning("Failed to send WS message: %s", e)


class _StreamRequestFailure(Exception):
    def __init__(self, payload: dict[str, Any]):
        super().__init__(str(payload.get("error") or "模型请求失败"))
        self.payload = payload


class _RetryAwareWebSocket:
    def __init__(self, ws: Any):
        self.ws = ws
        self.output_started = False

    async def send_json(self, payload: dict[str, Any]) -> None:
        if payload.get("type") == "error" and not self.output_started:
            raise _StreamRequestFailure(payload)
        if payload.get("type") in {"token", "pet_control", "done"}:
            self.output_started = True
        await self.ws.send_json(payload)


class LLMClient:
    """Provider-aware LLM client with a normalized chat-completion result."""

    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        timeout: float = 60.0,
        provider: str = "custom",
        image_detail: str = "auto",
        diagnostics: VoiceDiagnostics | None = None,
    ):
        self.provider = normalize_llm_provider(provider, base_url)
        self.supports_tool_deltas = True
        self.streaming_tool_calls_supported = (
            llm_protocol(self.provider, base_url) == "openai-chat-completions"
        )
        self._fallback_clients: list[tuple[str, LLMClient]] = []
        self._profile_clients: dict[str, LLMClient] = {}
        self._owns_profile_clients = True
        self.profile_settings: dict[str, Any] = {}
        self._request_max_retries = 0
        self.profile_id = ""
        self.base_url = normalize_llm_base_url(base_url, self.provider)
        self.api_key = api_key
        self.model = model
        self.timeout = timeout
        normalized_detail = str(image_detail or "auto").strip().lower()
        self.image_detail = (
            normalized_detail
            if normalized_detail in {"low", "high", "auto", "original"}
            else "auto"
        )
        self.diagnostics = diagnostics or VoiceDiagnostics()
        self._http: httpx.AsyncClient | None = None
        self._tool_calls_supported: bool | None = None
        self._preconnect_lock = asyncio.Lock()
        self._preconnect_task: asyncio.Task[bool] | None = None
        self._preconnect_last_attempt_monotonic: float | None = None
        self._preconnect_last_elapsed_ms: float | None = None
        self._preconnect_last_ok: bool | None = None
        self._preconnect_last_reached_upstream: bool | None = None
        self._preconnect_last_http_status: int | None = None
        self._preconnect_last_error: str | None = None
        self._preconnect_attempts = 0
        self._preconnect_failures = 0

    def configure_fallbacks(
        self,
        *,
        profiles: dict[str, dict[str, Any]],
        profile_ids: list[str],
        active_profile_id: str = "",
        request_max_retries: int = 0,
    ) -> None:
        self.profile_id = active_profile_id
        self._request_max_retries = max(0, min(3, int(request_max_retries)))
        for profile_id, profile in profiles.items():
            if profile_id == active_profile_id or not isinstance(profile, dict):
                continue
            if not profile.get("base_url") or not profile.get("model"):
                continue
            client = LLMClient(
                str(profile["base_url"]),
                str(profile.get("api_key") or ""),
                str(profile["model"]),
                float(profile.get("timeout") or self.timeout),
                provider=str(profile.get("provider") or "custom"),
                diagnostics=self.diagnostics,
            )
            client.profile_id = profile_id
            client.profile_settings = dict(profile)
            client._request_max_retries = self._request_max_retries
            client._owns_profile_clients = False
            self._profile_clients[profile_id] = client
        self.profile_settings = dict(profiles.get(active_profile_id) or {})
        self._fallback_clients = [
            (profile_id, self._profile_clients[profile_id])
            for profile_id in dict.fromkeys(profile_ids)
            if profile_id in self._profile_clients
        ]

        shared_profiles = {self.profile_id: self, **self._profile_clients}
        for profile_id, client in self._profile_clients.items():
            client._profile_clients = {key: value for key, value in shared_profiles.items() if key != profile_id}
            client._fallback_clients = [
                (key, shared_profiles[key]) for key in dict.fromkeys(profile_ids)
                if key in shared_profiles and key != profile_id
            ]

    def resolve_profile(self, profile_id: str) -> "LLMClient | None":
        """Resolve a configured profile without changing the global active client."""
        if profile_id == self.profile_id:
            return self
        return self._profile_clients.get(profile_id)

    @staticmethod
    def _retryable_request_error(exc: Exception) -> bool:
        if isinstance(exc, httpx.RequestError):
            return True
        if isinstance(exc, httpx.HTTPStatusError):
            return (
                exc.response.status_code in {408, 429}
                or exc.response.status_code >= 500
            )
        if isinstance(exc, _StreamRequestFailure) and exc.payload.get("retryable"):
            return True
        return bool(re.search(r"LLM API (?:408|429|5[0-9]{2})\b", str(exc)))

    async def _request_with_fallback(
        self,
        method: str,
        messages: list[dict[str, Any]],
        **kwargs: Any,
    ) -> Any:
        # Tool results bind the continuation to its original execution context.
        candidates = [(self.profile_id, self)]
        last_user_index = next(
            (index for index in range(len(messages) - 1, -1, -1) if messages[index].get("role") == "user"),
            -1,
        )
        tool_continuation = any(message.get("role") == "tool" for message in messages[last_user_index + 1:])
        retry_count = 0 if tool_continuation else self._request_max_retries
        if not tool_continuation:
            candidates.extend(self._fallback_clients)
        last_error: Exception | None = None
        for index, (profile_id, client) in enumerate(candidates):
            if client._http is None:
                await client.connect()
            request_kwargs = dict(kwargs)
            if client.profile_settings:
                for field in (
                    "temperature",
                    "top_p",
                    "top_k",
                    "min_p",
                    "frequency_penalty",
                    "presence_penalty",
                    "repetition_penalty",
                ):
                    if field in client.profile_settings and (
                        index or request_kwargs.get(field) is None
                    ):
                        request_kwargs[field] = client.profile_settings[field]
            if index:
                request_kwargs.pop("model", None)
                logging.getLogger("yuizaki.activity").warning(
                    "模型连接失败，切换至档案 %s（%s）", profile_id, client.model
                )
            for attempt in range(retry_count + 1):
                try:
                    result = await getattr(client, method)(messages, **request_kwargs)
                    if isinstance(result, dict):
                        result["_profile_id"] = profile_id
                    return result
                except Exception as exc:
                    if not self._retryable_request_error(exc) or getattr(
                        exc, "output_started", False
                    ):
                        raise
                    last_error = exc
                    if attempt < retry_count:
                        await asyncio.sleep(min(0.25 * 2**attempt, 2.0))
        if last_error is not None:
            raise last_error
        raise RuntimeError("没有可用的模型档案")

    async def connect(self) -> None:
        """Initialize HTTP client."""
        if self._http is not None:
            return
        if not self.base_url.strip():
            self._http = None
            logger.info(
                "LLM client left cold because no provider endpoint is configured"
            )
            return
        self._http = httpx.AsyncClient(timeout=self.timeout)
        logger.info(
            "LLM client connected to %s (provider=%s)", self.base_url, self.provider
        )

    async def disconnect(self) -> None:
        """Close HTTP client."""
        preconnect_task = self._preconnect_task
        if preconnect_task is not None and not preconnect_task.done():
            preconnect_task.cancel()
            try:
                await preconnect_task
            except asyncio.CancelledError:
                pass
        self._preconnect_task = None
        if self._owns_profile_clients:
            for client in self._profile_clients.values():
                await client.disconnect()
        if self._http:
            await self._http.aclose()
            self._http = None
            logger.info("LLM client disconnected")

    def _preconnect_cooldown_remaining(self) -> float:
        last_attempt = self._preconnect_last_attempt_monotonic
        if last_attempt is None:
            return 0.0
        return max(0.0, _PRECONNECT_COOLDOWN_SECONDS - (time.monotonic() - last_attempt))

    async def preconnect(self, *, force: bool = False) -> bool:
        """Reach the provider without generating tokens so the HTTP pool is warm."""
        async with self._preconnect_lock:
            http_client = self._http
            if http_client is None:
                return False
            if not force and self._preconnect_cooldown_remaining() > 0:
                return bool(self._preconnect_last_reached_upstream)

            self._preconnect_last_attempt_monotonic = time.monotonic()
            self._preconnect_attempts += 1
            started = time.perf_counter()
            self._preconnect_last_ok = None
            self._preconnect_last_reached_upstream = False
            self._preconnect_last_http_status = None
            self._preconnect_last_error = None
            try:
                response = await http_client.get(
                    llm_models_url(self.base_url, self.provider),
                    headers=build_llm_auth_headers(self.api_key, self.provider),
                    timeout=min(max(float(self.timeout), 0.1), _PRECONNECT_TIMEOUT_SECONDS),
                )
            except asyncio.CancelledError:
                self._preconnect_last_error = "preconnect cancelled"
                raise
            except httpx.RequestError as exc:
                self._preconnect_failures += 1
                self._preconnect_last_ok = False
                self._preconnect_last_error = redact_error_text(str(exc), limit=240, secrets=[self.api_key])
                logger.debug("LLM preconnect failed: %s", self._preconnect_last_error)
                return False
            finally:
                self._preconnect_last_elapsed_ms = round((time.perf_counter() - started) * 1000, 2)

            self._preconnect_last_reached_upstream = True
            self._preconnect_last_http_status = response.status_code
            self._preconnect_last_ok = response.is_success
            logger.debug(
                "LLM preconnect reached provider=%s status=%d elapsed_ms=%.2f",
                self.provider,
                response.status_code,
                self._preconnect_last_elapsed_ms,
            )
            return True

    def schedule_preconnect(self) -> bool:
        """Queue a deduplicated, non-blocking preconnect attempt."""
        if self._http is None or self._preconnect_cooldown_remaining() > 0:
            return False
        current = self._preconnect_task
        if current is not None and not current.done():
            return False

        task = asyncio.create_task(self.preconnect(), name="llm-http-preconnect")
        self._preconnect_task = task

        def _consume_result(done: asyncio.Task[bool]) -> None:
            try:
                done.result()
            except asyncio.CancelledError:
                pass
            except Exception as exc:  # pragma: no cover - defensive task boundary
                logger.warning(
                    "Unexpected LLM preconnect failure: %s",
                    redact_error_text(str(exc), secrets=[self.api_key]),
                )

        task.add_done_callback(_consume_result)
        return True

    def status_snapshot(self) -> dict[str, object]:
        """Return transport diagnostics without exposing credentials or prompts."""
        model_limits = get_model_limits(self.provider, self.model)
        return {
            "available": self._http is not None,
            "provider": self.provider,
            "protocol": llm_protocol(self.provider, self.base_url),
            "model": self.model,
            "model_limits": model_limits,
            "effective_context_max_tokens": _effective_model_budget(
                self.model,
                None,
                int(
                    self.profile_settings.get("context_max_tokens")
                    or config.llm.context_max_tokens
                ),
                "context_window_tokens",
                provider=self.provider,
                log_clamp=False,
            ),
            "effective_default_max_output_tokens": _effective_model_budget(
                self.model,
                None,
                int(
                    self.profile_settings.get("default_max_output_tokens")
                    or config.llm.default_max_output_tokens
                ),
                "max_output_tokens",
                provider=self.provider,
                log_clamp=False,
            ),
            "preconnect_running": bool(
                self._preconnect_task and not self._preconnect_task.done()
            ),
            "preconnect_cooldown_seconds": _PRECONNECT_COOLDOWN_SECONDS,
            "preconnect_cooldown_remaining_ms": round(
                self._preconnect_cooldown_remaining() * 1000, 2
            ),
            "preconnect_attempts": self._preconnect_attempts,
            "preconnect_failures": self._preconnect_failures,
            "last_preconnect_elapsed_ms": self._preconnect_last_elapsed_ms,
            "last_preconnect_ok": self._preconnect_last_ok,
            "last_preconnect_reached_upstream": self._preconnect_last_reached_upstream,
            "last_preconnect_http_status": self._preconnect_last_http_status,
            "last_preconnect_error": self._preconnect_last_error,
        }

    async def stream_chat(
        self,
        ws: Any,
        gen: Generation,
        mgr: GenerationManager,
        messages: list[dict[str, Any]],
        max_output_tokens: int | None = None,
        pet_control_context: dict[str, Any] | None = None,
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
    ) -> None:
        proxy = _RetryAwareWebSocket(ws)
        options = {
            "max_output_tokens": max_output_tokens,
            "pet_control_context": pet_control_context,
            "model": model,
            "temperature": temperature,
            "top_p": top_p,
            "top_k": top_k,
            "min_p": min_p,
            "frequency_penalty": frequency_penalty,
            "presence_penalty": presence_penalty,
            "repetition_penalty": repetition_penalty,
            "reasoning_effort": reasoning_effort,
            "thinking": thinking,
        }
        try:
            await self._request_with_fallback(
                "_stream_chat_request", messages, ws=proxy, gen=gen, mgr=mgr, **options,
            )
        except _StreamRequestFailure as exc:
            await _safe_send(ws, gen, exc.payload)

    async def _stream_chat_request(
        self,
        messages: list[dict[str, Any]],
        *,
        ws: Any,
        gen: Generation,
        mgr: GenerationManager,
        **kwargs: Any,
    ) -> None:
        await self._stream_chat(ws, gen, mgr, messages, **kwargs)

    async def _stream_chat(
        self,
        ws: Any,
        gen: Generation,
        mgr: GenerationManager,
        messages: list[dict[str, Any]],
        max_output_tokens: int | None = None,
        pet_control_context: dict[str, Any] | None = None,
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
    ) -> None:
        """
        Stream chat completion from LLM.
        Accumulates tokens, saves to history, and triggers TTS on completion.
        """
        if not self._http:
            logger.error("LLM client not connected")
            await _safe_send(
                ws,
                gen,
                {
                    "type": "error",
                    "session_id": gen.session_id,
                    "generation_id": gen.generation_id,
                    "error": "LLM client not initialized",
                },
            )
            return

        sid, gid = gen.session_id, gen.generation_id
        stream_started_at = time.monotonic()

        headers = build_llm_auth_headers(self.api_key, self.provider)

        body: dict[str, Any] = {
            "model": self.model,
            "stream": True,
        }
        _apply_config_generation_defaults(body)
        _apply_generation_options(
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
        effective_output_tokens = _effective_model_budget(
            selected_model,
            max_output_tokens,
            int(
                self.profile_settings.get("default_max_output_tokens")
                or config.llm.default_max_output_tokens
            ),
            "max_output_tokens",
            provider=self.provider,
        )
        output_token_field = resolve_generation_capabilities(
            self.provider, body["model"]
        )["outputTokenField"]
        body[output_token_field] = effective_output_tokens
        if not is_claude_provider(self.provider):
            _apply_pet_control_response_format(body, pet_control_context)

        # Week 2: apply context window governance before request.
        context_max_tokens = _effective_model_budget(
            selected_model,
            None,
            int(
                self.profile_settings.get("context_max_tokens")
                or config.llm.context_max_tokens
            ),
            "context_window_tokens",
            provider=self.provider,
        )
        reserve_tokens = effective_output_tokens
        summary_text = mgr.get_summary(sid)
        windowed_messages, stats = build_and_truncate_layered_context(
            messages=messages,
            max_context_tokens=context_max_tokens,
            reserved_output_tokens=reserve_tokens,
            summary_text=summary_text,
        )
        body["messages"] = merge_messages_with_pet_control_prompt(
            windowed_messages, pet_control_context
        )

        # Periodic LLM summary rewrite for long sessions.
        # Run in background with a tight timeout to avoid delaying first token.
        if mgr.should_rewrite_summary(sid):

            async def _background_rewrite() -> None:
                try:
                    await asyncio.wait_for(
                        self.rewrite_session_summary(mgr, sid, source="auto"),
                        timeout=1.2,
                    )
                except TimeoutError:
                    mgr.record_summary_audit(
                        sid,
                        source="auto",
                        outcome="timeout",
                        detail="background timeout",
                    )
                    logger.warning("[%s/%s] summary rewrite timeout", sid, gid)
                except Exception as exc:
                    mgr.record_summary_audit(
                        sid,
                        source="auto",
                        outcome="error",
                        detail=redact_error_text(str(exc), secrets=[self.api_key]),
                    )
                    logger.warning(
                        "[%s/%s] summary rewrite failed: %s",
                        sid,
                        gid,
                        redact_error_text(str(exc), secrets=[self.api_key]),
                    )

            asyncio.create_task(
                _background_rewrite(),
                name=f"summary-rewrite-{sid}-{gid}",
            )

        reply_decoder = IncrementalJsonReplyDecoder() if pet_control_context else None
        raw_stream_parts: list[str] = []
        streamed_reply_parts: list[str] = []
        first_token_recorded = False

        async def _emit_visible_reply(content: str) -> None:
            nonlocal first_token_recorded
            if not content:
                return
            if not first_token_recorded:
                self.diagnostics.record_elapsed(
                    "first_token",
                    stream_started_at,
                    provider=self.provider,
                    request_id=gid,
                )
                first_token_recorded = True
            gen.mark("llm_first_token")
            gen.tokens.append(content)
            streamed_reply_parts.append(content)
            await _safe_send(
                ws,
                gen,
                {
                    "type": "token",
                    "session_id": sid,
                    "generation_id": gid,
                    "content": content,
                },
            )

        async def _consume_stream_content(content: str) -> None:
            raw_stream_parts.append(content)
            visible = (
                reply_decoder.feed(content) if reply_decoder is not None else content
            )
            await _emit_visible_reply(visible)

        async def _reconcile_final_reply(final_reply: str) -> None:
            streamed_reply = "".join(streamed_reply_parts)
            if not final_reply or streamed_reply == final_reply:
                return
            if final_reply.startswith(streamed_reply):
                await _emit_visible_reply(final_reply[len(streamed_reply):])
            elif not streamed_reply:
                await _emit_visible_reply(final_reply)

        if is_claude_provider(self.provider):
            gen.mark("llm_request")
            gen.mark("llm_request_started")
            url = llm_chat_url(self.base_url, self.provider)
            claude_payload = _messages_to_claude_payload(body)
            claude_payload["stream"] = True
            logger.info(
                "[%s/%s] Claude LLM stream start msgs=%d budget=%d used=%d dropped=%d reserve=%d",
                sid,
                gid,
                len(windowed_messages),
                stats.budget_tokens,
                stats.input_tokens,
                stats.dropped_messages,
                reserve_tokens,
            )
            try:
                async with self._http.stream(
                    "POST",
                    url,
                    json=claude_payload,
                    headers=headers,
                ) as resp:
                    resp.raise_for_status()

                    async for content in _iter_claude_text_deltas(resp):
                        if gen.cancel.is_set():
                            logger.info(
                                "[%s/%s] interrupted during Claude LLM stream", sid, gid
                            )
                            break

                        await _consume_stream_content(content)

                if gen.cancel.is_set() or gen.invalidated:
                    return

                gen.mark("llm_completed")

                final_reply, pet_control = extract_pet_control_payload(
                    "".join(raw_stream_parts)
                )
                pet_control = filter_pet_control_payload(
                    pet_control, pet_control_context
                )
                await _reconcile_final_reply(final_reply)

                if final_reply:
                    gen.tokens = [final_reply]
                    mgr.append_history(sid, "assistant", final_reply)

                if pet_control:
                    gen.pet_control = pet_control
                    await _safe_send(
                        ws,
                        gen,
                        {
                            "type": "pet_control",
                            "session_id": sid,
                            "generation_id": gid,
                            "pet_control": pet_control,
                        },
                    )

                await _safe_send(
                    ws,
                    gen,
                    {
                        "type": "done",
                        "session_id": sid,
                        "generation_id": gid,
                        "content": final_reply,
                    },
                )
                logger.info(
                    "[%s/%s] Claude LLM stream done chars=%d",
                    sid,
                    gid,
                    len(final_reply),
                )
            except httpx.HTTPStatusError as exc:
                body_text = _safe_response_excerpt(
                    exc.response, limit=300, secrets=[self.api_key]
                )
                logger.error(
                    "[%s/%s] Claude LLM HTTP %d: %s",
                    sid,
                    gid,
                    exc.response.status_code,
                    body_text,
                )
                await _safe_send(
                    ws,
                    gen,
                    {
                        "type": "error",
                        "session_id": sid,
                        "generation_id": gid,
                        "error": f"LLM API {exc.response.status_code}: {body_text}",
                    },
                )
            except (httpx.RequestError, json.JSONDecodeError, RuntimeError) as exc:
                logger.error(
                    "[%s/%s] Claude LLM stream error: %s",
                    sid,
                    gid,
                    redact_error_text(str(exc), secrets=[self.api_key]),
                )
                await _safe_send(
                    ws,
                    gen,
                    {
                        "type": "error",
                        "session_id": sid,
                        "generation_id": gid,
                        "error": redact_error_text(str(exc), secrets=[self.api_key]),
                        "retryable": isinstance(exc, httpx.RequestError),
                    },
                )
            return

        if llm_protocol(self.provider, self.base_url) == "gemini-generate-content":
            gen.mark("llm_request")
            gen.mark("llm_request_started")
            url = llm_request_url(
                self.base_url, self.provider, model=body["model"], stream=True
            )
            payload = _messages_to_gemini_payload(body)
            # Gemini's native streaming endpoint uses SSE and returns the same
            # candidate/parts envelope for every chunk.
            try:
                async with self._http.stream(
                    "POST",
                    f"{url}?alt=sse",
                    json=payload,
                    headers=headers,
                ) as resp:
                    resp.raise_for_status()
                    async for content in _iter_gemini_text_deltas(resp):
                        if gen.cancel.is_set():
                            break
                        await _consume_stream_content(content)
                if gen.cancel.is_set() or gen.invalidated:
                    return
                gen.mark("llm_completed")
                final_reply, pet_control = extract_pet_control_payload(
                    "".join(raw_stream_parts)
                )
                pet_control = filter_pet_control_payload(
                    pet_control, pet_control_context
                )
                await _reconcile_final_reply(final_reply)
                if final_reply:
                    gen.tokens = [final_reply]
                    mgr.append_history(sid, "assistant", final_reply)
                if pet_control:
                    gen.pet_control = pet_control
                    await _safe_send(
                        ws,
                        gen,
                        {
                            "type": "pet_control",
                            "session_id": sid,
                            "generation_id": gid,
                            "pet_control": pet_control,
                        },
                    )
                await _safe_send(
                    ws,
                    gen,
                    {
                        "type": "done",
                        "session_id": sid,
                        "generation_id": gid,
                        "content": final_reply,
                    },
                )
            except httpx.HTTPStatusError as exc:
                body_text = _safe_response_excerpt(
                    exc.response, limit=300, secrets=[self.api_key]
                )
                await _safe_send(
                    ws,
                    gen,
                    {
                        "type": "error",
                        "session_id": sid,
                        "generation_id": gid,
                        "error": f"LLM API {exc.response.status_code}: {body_text}",
                    },
                )
            except (httpx.RequestError, json.JSONDecodeError, RuntimeError) as exc:
                await _safe_send(
                    ws,
                    gen,
                    {
                        "type": "error",
                        "session_id": sid,
                        "generation_id": gid,
                        "error": redact_error_text(str(exc), secrets=[self.api_key]),
                        "retryable": isinstance(exc, httpx.RequestError),
                    },
                )
            return

        url = llm_chat_url(self.base_url, self.provider)
        gen.mark("llm_request")
        gen.mark("llm_request_started")
        logger.info(
            "[%s/%s] LLM start msgs=%d budget=%d used=%d dropped=%d reserve=%d",
            sid,
            gid,
            len(windowed_messages),
            stats.budget_tokens,
            stats.input_tokens,
            stats.dropped_messages,
            reserve_tokens,
        )

        request_body = body
        compat_retry_attempts = 0
        try:
            while True:
                try:
                    async with self._http.stream(
                        "POST",
                        url,
                        json=request_body,
                        headers=headers,
                    ) as resp:
                        resp.raise_for_status()

                        async for raw_line in resp.aiter_lines():
                            if gen.cancel.is_set():
                                logger.info(
                                    "[%s/%s] interrupted during LLM stream", sid, gid
                                )
                                break

                            data_str = _parse_sse_data(raw_line)
                            if data_str is None:
                                continue

                            chunk = json.loads(data_str)
                            choices = chunk.get("choices")
                            if not choices:
                                continue

                            delta = choices[0].get("delta", {})
                            content = delta.get("content")
                            if not content:
                                continue

                            await _consume_stream_content(content)
                    break
                except httpx.HTTPStatusError as exc:
                    body_text = _safe_response_excerpt(
                        exc.response, limit=300, secrets=[self.api_key]
                    )
                    retry_body = None
                    if (
                        compat_retry_attempts < _GENERATION_COMPAT_MAX_RETRIES
                        and exc.response.status_code in {400, 422}
                    ):
                        retry_body = (
                            _structured_output_compat_retry_body(
                                request_body, body_text
                            )
                            or _generation_compat_retry_body(request_body, body_text)
                            or _multimodal_compat_retry_body(request_body, body_text)
                        )
                    if retry_body is not None:
                        compat_retry_attempts += 1
                        request_body = retry_body
                        continue
                    raise

            # ── post-stream ─────────────────────────────────────────
            if gen.cancel.is_set() or gen.invalidated:
                return

            gen.mark("llm_completed")

            final_reply, pet_control = extract_pet_control_payload(
                "".join(raw_stream_parts)
            )
            pet_control = filter_pet_control_payload(pet_control, pet_control_context)
            await _reconcile_final_reply(final_reply)

            # ── persist assistant reply to history ───────
            if final_reply:
                gen.tokens = [final_reply]
                mgr.append_history(sid, "assistant", final_reply)

            if pet_control:
                gen.pet_control = pet_control
                await _safe_send(
                    ws,
                    gen,
                    {
                        "type": "pet_control",
                        "session_id": sid,
                        "generation_id": gid,
                        "pet_control": pet_control,
                    },
                )

            await _safe_send(
                ws,
                gen,
                {
                    "type": "done",
                    "session_id": sid,
                    "generation_id": gid,
                    "content": final_reply,
                },
            )
            logger.info("[%s/%s] LLM done  chars=%d", sid, gid, len(final_reply))

        except httpx.HTTPStatusError as exc:
            body_text = _safe_response_excerpt(
                exc.response, limit=300, secrets=[self.api_key]
            )
            logger.error(
                "[%s/%s] LLM HTTP %d: %s",
                sid,
                gid,
                exc.response.status_code,
                body_text,
            )
            await _safe_send(
                ws,
                gen,
                {
                    "type": "error",
                    "session_id": sid,
                    "generation_id": gid,
                    "error": f"LLM API {exc.response.status_code}: {body_text}",
                },
            )
        except (httpx.RequestError, json.JSONDecodeError) as exc:
            logger.error(
                "[%s/%s] LLM error: %s",
                sid,
                gid,
                redact_error_text(str(exc), secrets=[self.api_key]),
            )
            await _safe_send(
                ws,
                gen,
                {
                    "type": "error",
                    "session_id": sid,
                    "generation_id": gid,
                    "error": redact_error_text(str(exc), secrets=[self.api_key]),
                    "retryable": isinstance(exc, httpx.RequestError),
                },
            )

    async def complete_chat(
        self, messages: list[dict[str, Any]], **kwargs: Any
    ) -> dict[str, Any]:
        return await self._request_with_fallback("_complete_chat", messages, **kwargs)

    async def _complete_chat(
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
        return await complete_chat_request(
            self,
            messages,
            max_output_tokens=max_output_tokens,
            pet_control_context=pet_control_context,
            tools=tools,
            model=model,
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

    async def stream_chat_with_tools(
        self, messages: list[dict[str, Any]], **kwargs: Any
    ) -> dict[str, Any]:
        return await self._request_with_fallback(
            "_stream_chat_with_tools", messages, **kwargs
        )

    async def _stream_chat_with_tools(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        on_delta: Any = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        return await stream_chat_with_tools_request(
            self,
            messages,
            tools=tools,
            on_delta=on_delta,
            **kwargs,
        )

    async def rewrite_session_summary(
        self,
        mgr: GenerationManager,
        session_id: str,
        source: str = "manual",
    ) -> dict[str, Any]:
        """Force a single LLM-based summary rewrite for a session."""
        if not self._http:
            mgr.record_summary_audit(
                session_id, source=source, outcome="error", detail="llm_not_initialized"
            )
            return {"ok": False, "message": "LLM client not initialized"}

        source_text, source_revision = mgr.get_summary_rewrite_snapshot(session_id)
        if not source_text.strip():
            mgr.record_summary_audit(
                session_id, source=source, outcome="skipped", detail="no_source_text"
            )
            return {"ok": False, "message": "No source text for summary rewrite"}

        headers = build_llm_auth_headers(self.api_key, self.provider)

        rewritten = await _rewrite_summary_with_llm(
            http_client=self._http,
            base_url=self.base_url,
            headers=headers,
            model=self.model,
            source_text=source_text,
            provider=self.provider,
        )
        if not rewritten:
            mgr.record_summary_audit(
                session_id, source=source, outcome="error", detail="empty_summary"
            )
            return {"ok": False, "message": "Summary rewrite returned empty content"}

        if not mgr.apply_llm_summary(
            session_id, rewritten, expected_revision=source_revision
        ):
            mgr.record_summary_audit(
                session_id,
                source=source,
                outcome="skipped",
                detail="stale_summary_source",
            )
            return {"ok": False, "message": "Summary changed while rewrite was running"}

        scorer_mode = mgr.get_quality_scorer_mode()
        quality_detail = "quality=rule"
        if scorer_mode == "llm":
            allowed, reason = mgr.allow_llm_quality_scoring(session_id)
            if not allowed:
                quality_detail = f"quality=rule_skip({reason})"
            else:
                try:
                    scored = await _score_summary_with_llm(
                        http_client=self._http,
                        base_url=self.base_url,
                        headers=headers,
                        model=self.model,
                        summary_text=rewritten,
                        provider=self.provider,
                    )
                    if scored is not None:
                        mgr.update_quality_profile(
                            session_id,
                            scores=scored,
                            scorer="llm",
                            basis="llm-score-v1",
                        )
                        quality_detail = "quality=llm"
                    else:
                        quality_detail = "quality=rule_fallback(empty_llm_score)"
                except Exception as exc:
                    error_detail = redact_error_text(str(exc), secrets=[self.api_key])
                    quality_detail = f"quality=rule_fallback({error_detail})"

        mgr.record_summary_audit(
            session_id,
            source=source,
            outcome="ok",
            detail=f"len={len(rewritten)}; {quality_detail}",
        )
        return {
            "ok": True,
            "message": "Summary rewritten",
            "summary": rewritten,
            "stats": mgr.get_summary_stats(session_id),
        }

    async def test_connection(self) -> dict[str, Any]:
        """Test upstream LLM connectivity."""
        if not self._http:
            return {"ok": False, "message": "LLM client not initialized"}

        try:
            headers = build_llm_auth_headers(self.api_key, self.provider)
        except LlmCredentialError as exc:
            return {"ok": False, "message": str(exc)}
        native_gemini = (
            llm_protocol(self.provider, self.base_url) == "gemini-generate-content"
        )

        try:
            # Try OpenAI-compatible models endpoint first, but still verify the
            # chat endpoint because some providers expose models while rejecting
            # the configured chat model or payload shape.
            resp = await self._http.get(
                llm_models_url(self.base_url, self.provider), headers=headers
            )
            resp.raise_for_status()
        except httpx.RequestError as exc:
            logger.warning(
                "LLM models endpoint check failed: %s",
                redact_error_text(str(exc), secrets=[self.api_key]),
            )
        except httpx.HTTPStatusError as exc:
            body_text = _safe_response_excerpt(
                exc.response, limit=200, secrets=[self.api_key]
            )
            logger.warning(
                "LLM models endpoint HTTP %d: %s", exc.response.status_code, body_text
            )

        try:
            # Minimal non-stream chat request against the actual configured model.
            payload = {
                "model": self.model,
                "messages": [{"role": "user", "content": "ping"}],
                "stream": False,
                "max_tokens": 1,
            }
            _apply_generation_options(payload, provider=self.provider)
            request_payload = (
                _messages_to_claude_payload(payload)
                if is_claude_provider(self.provider)
                else _messages_to_gemini_payload(payload)
                if native_gemini
                else payload
            )
            resp = await self._http.post(
                llm_request_url(self.base_url, self.provider, model=self.model),
                json=request_payload,
                headers=headers,
            )
            resp.raise_for_status()
            return {"ok": True, "message": "LLM connection OK (provider chat endpoint)"}
        except httpx.HTTPStatusError as exc:
            body_text = _safe_response_excerpt(
                exc.response, limit=200, secrets=[self.api_key]
            )
            return {
                "ok": False,
                "message": f"LLM API {exc.response.status_code}: {body_text}",
            }
        except httpx.RequestError as exc:
            return {
                "ok": False,
                "message": f"LLM request failed: {redact_error_text(str(exc), secrets=[self.api_key])}",
            }

    async def list_models(self) -> list[str]:
        if not self._http:
            raise RuntimeError("LLM client not connected")
        resp = await self._http.get(
            llm_models_url(self.base_url, self.provider),
            headers=build_llm_auth_headers(self.api_key, self.provider),
        )
        resp.raise_for_status()
        return extract_model_ids(resp.json())
