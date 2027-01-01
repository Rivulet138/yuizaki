"""Provider text streaming and desktop chat generation events."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any, Protocol

import httpx

from ..core.config import config
from ..core.state import Generation, GenerationManager
from ..pet_control import (
    IncrementalJsonReplyDecoder,
    extract_pet_control_payload,
    filter_pet_control_payload,
    merge_messages_with_pet_control_prompt,
)
from ..system.voice_diagnostics import VoiceDiagnostics
from .context_window import build_and_truncate_layered_context
from .generation_parameters import resolve_generation_capabilities
from .generation_request import (
    _apply_config_generation_defaults,
    _apply_generation_options,
    _effective_model_budget,
)
from .http_transport import _safe_response_excerpt
from .provider_helpers import (
    _iter_claude_text_deltas,
    _iter_gemini_text_deltas,
    _messages_to_claude_payload,
    _messages_to_gemini_payload,
    _parse_sse_data,
)
from .providers import (
    build_llm_auth_headers,
    is_claude_provider,
    llm_chat_url,
    llm_protocol,
    llm_request_url,
)
from .request_compat import (
    _GENERATION_COMPAT_MAX_RETRIES,
    _apply_pet_control_response_format,
    _generation_compat_retry_body,
    _multimodal_compat_retry_body,
    _structured_output_compat_retry_body,
    redact_error_text,
)

logger = logging.getLogger("yuizaki.llm")


class StreamingChatClient(Protocol):
    _http: httpx.AsyncClient | None
    api_key: str
    base_url: str
    model: str
    provider: str
    profile_settings: dict[str, Any]
    diagnostics: VoiceDiagnostics

    async def rewrite_session_summary(
        self, mgr: GenerationManager, session_id: str, source: str = "manual"
    ) -> dict[str, Any]: ...


async def send_active_generation(ws: Any, gen: Generation, msg: dict[str, object]) -> None:
    """Send message to WebSocket, respecting cancellation."""
    if gen.invalidated or gen.cancel.is_set():
        return
    try:
        await ws.send_json(msg)
    except (ConnectionError, OSError, RuntimeError) as e:
        logger.warning("Failed to send WS message: %s", e)


async def stream_chat_reply(
    client: StreamingChatClient,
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
    if not client._http:
        logger.error("LLM client not connected")
        await send_active_generation(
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

    headers = build_llm_auth_headers(client.api_key, client.provider)

    body: dict[str, Any] = {
        "model": client.model,
        "stream": True,
    }
    _apply_config_generation_defaults(body)
    _apply_generation_options(
        body,
        model=model,
        provider=client.provider,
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
    selected_model = str(model or client.model or "").strip()
    effective_output_tokens = _effective_model_budget(
        selected_model,
        max_output_tokens,
        int(
            client.profile_settings.get("default_max_output_tokens")
            or config.llm.default_max_output_tokens
        ),
        "max_output_tokens",
        provider=client.provider,
    )
    output_token_field = resolve_generation_capabilities(
        client.provider, body["model"]
    )["outputTokenField"]
    body[output_token_field] = effective_output_tokens
    if not is_claude_provider(client.provider):
        _apply_pet_control_response_format(body, pet_control_context)

    # Week 2: apply context window governance before request.
    context_max_tokens = _effective_model_budget(
        selected_model,
        None,
        int(
            client.profile_settings.get("context_max_tokens")
            or config.llm.context_max_tokens
        ),
        "context_window_tokens",
        provider=client.provider,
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
                    client.rewrite_session_summary(mgr, sid, source="auto"),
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
            except Exception as exc:  # noqa: BLE001
                mgr.record_summary_audit(
                    sid,
                    source="auto",
                    outcome="error",
                    detail=redact_error_text(str(exc), secrets=[client.api_key]),
                )
                logger.warning(
                    "[%s/%s] summary rewrite failed: %s",
                    sid,
                    gid,
                    redact_error_text(str(exc), secrets=[client.api_key]),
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
            client.diagnostics.record_elapsed(
                "first_token",
                stream_started_at,
                provider=client.provider,
                request_id=gid,
            )
            first_token_recorded = True
        gen.mark("llm_first_token")
        gen.tokens.append(content)
        streamed_reply_parts.append(content)
        await send_active_generation(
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

    if is_claude_provider(client.provider):
        gen.mark("llm_request")
        gen.mark("llm_request_started")
        url = llm_chat_url(client.base_url, client.provider)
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
            async with client._http.stream(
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
                await send_active_generation(
                    ws,
                    gen,
                    {
                        "type": "pet_control",
                        "session_id": sid,
                        "generation_id": gid,
                        "pet_control": pet_control,
                    },
                )

            await send_active_generation(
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
                exc.response, limit=300, secrets=[client.api_key]
            )
            logger.error(
                "[%s/%s] Claude LLM HTTP %d: %s",
                sid,
                gid,
                exc.response.status_code,
                body_text,
            )
            await send_active_generation(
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
                redact_error_text(str(exc), secrets=[client.api_key]),
            )
            await send_active_generation(
                ws,
                gen,
                {
                    "type": "error",
                    "session_id": sid,
                    "generation_id": gid,
                    "error": redact_error_text(str(exc), secrets=[client.api_key]),
                    "retryable": isinstance(exc, httpx.RequestError),
                },
            )
        return

    if llm_protocol(client.provider, client.base_url) == "gemini-generate-content":
        gen.mark("llm_request")
        gen.mark("llm_request_started")
        url = llm_request_url(
            client.base_url, client.provider, model=body["model"], stream=True
        )
        payload = _messages_to_gemini_payload(body)
        # Gemini's native streaming endpoint uses SSE and returns the same
        # candidate/parts envelope for every chunk.
        try:
            async with client._http.stream(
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
                await send_active_generation(
                    ws,
                    gen,
                    {
                        "type": "pet_control",
                        "session_id": sid,
                        "generation_id": gid,
                        "pet_control": pet_control,
                    },
                )
            await send_active_generation(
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
                exc.response, limit=300, secrets=[client.api_key]
            )
            await send_active_generation(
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
            await send_active_generation(
                ws,
                gen,
                {
                    "type": "error",
                    "session_id": sid,
                    "generation_id": gid,
                    "error": redact_error_text(str(exc), secrets=[client.api_key]),
                    "retryable": isinstance(exc, httpx.RequestError),
                },
            )
        return

    url = llm_chat_url(client.base_url, client.provider)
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
                async with client._http.stream(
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
                    exc.response, limit=300, secrets=[client.api_key]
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
            await send_active_generation(
                ws,
                gen,
                {
                    "type": "pet_control",
                    "session_id": sid,
                    "generation_id": gid,
                    "pet_control": pet_control,
                },
            )

        await send_active_generation(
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
            exc.response, limit=300, secrets=[client.api_key]
        )
        logger.error(
            "[%s/%s] LLM HTTP %d: %s",
            sid,
            gid,
            exc.response.status_code,
            body_text,
        )
        await send_active_generation(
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
            redact_error_text(str(exc), secrets=[client.api_key]),
        )
        await send_active_generation(
            ws,
            gen,
            {
                "type": "error",
                "session_id": sid,
                "generation_id": gid,
                "error": redact_error_text(str(exc), secrets=[client.api_key]),
                "retryable": isinstance(exc, httpx.RequestError),
            },
        )
