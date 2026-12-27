"""Connection probes and credential-safe HTTP error reporting."""

import logging
from collections.abc import Iterable
from typing import Any, NoReturn

import httpx

from .generation_request import _apply_generation_options
from .provider_helpers import _messages_to_claude_payload, _messages_to_gemini_payload
from .providers import (
    LlmCredentialError,
    build_llm_auth_headers,
    is_claude_provider,
    llm_models_url,
    llm_protocol,
    llm_request_url,
)
from .request_compat import redact_error_text

logger = logging.getLogger("yuizaki.llm")


def _response_excerpt(response: httpx.Response) -> str:
    try:
        return response.text if response.text else ""
    except httpx.ResponseNotRead:
        return "<stream response body not read>"


def _safe_response_excerpt(
    response: httpx.Response, limit: int = 500, secrets: Iterable[str] = ()
) -> str:
    request_secrets: list[str] = []
    request = response.request
    for name in ("authorization", "x-api-key", "x-goog-api-key"):
        value = request.headers.get(name)
        if value:
            request_secrets.append(value.removeprefix("Bearer "))
    return redact_error_text(
        _response_excerpt(response), limit=limit, secrets=[*secrets, *request_secrets]
    )


def _raise_llm_http_error(exc: httpx.HTTPStatusError, *, context: str) -> NoReturn:
    body_text = _safe_response_excerpt(exc.response)
    logger.error(
        "%s HTTP %d: %s",
        context,
        exc.response.status_code,
        body_text,
    )
    raise RuntimeError(f"LLM API {exc.response.status_code}: {body_text}") from exc


async def probe_chat_connection(
    http: httpx.AsyncClient | None,
    *,
    api_key: str,
    provider: str,
    base_url: str,
    model: str,
) -> dict[str, Any]:
    """Verify the configured chat endpoint after a best-effort models request."""
    if not http:
        return {"ok": False, "message": "LLM client not initialized"}

    try:
        headers = build_llm_auth_headers(api_key, provider)
    except LlmCredentialError as exc:
        return {"ok": False, "message": str(exc)}
    native_gemini = (
        llm_protocol(provider, base_url) == "gemini-generate-content"
    )

    try:
        # Try OpenAI-compatible models endpoint first, but still verify the
        # chat endpoint because some providers expose models while rejecting
        # the configured chat model or payload shape.
        resp = await http.get(
            llm_models_url(base_url, provider), headers=headers
        )
        resp.raise_for_status()
    except httpx.RequestError as exc:
        logger.warning(
            "LLM models endpoint check failed: %s",
            redact_error_text(str(exc), secrets=[api_key]),
        )
    except httpx.HTTPStatusError as exc:
        body_text = _safe_response_excerpt(
            exc.response, limit=200, secrets=[api_key]
        )
        logger.warning(
            "LLM models endpoint HTTP %d: %s", exc.response.status_code, body_text
        )

    try:
        # Minimal non-stream chat request against the actual configured model.
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": "ping"}],
            "stream": False,
            "max_tokens": 1,
        }
        _apply_generation_options(payload, provider=provider)
        request_payload = (
            _messages_to_claude_payload(payload)
            if is_claude_provider(provider)
            else _messages_to_gemini_payload(payload)
            if native_gemini
            else payload
        )
        resp = await http.post(
            llm_request_url(base_url, provider, model=model),
            json=request_payload,
            headers=headers,
        )
        resp.raise_for_status()
        return {"ok": True, "message": "LLM connection OK (provider chat endpoint)"}
    except httpx.HTTPStatusError as exc:
        body_text = _safe_response_excerpt(
            exc.response, limit=200, secrets=[api_key]
        )
        return {
            "ok": False,
            "message": f"LLM API {exc.response.status_code}: {body_text}",
        }
    except httpx.RequestError as exc:
        detail = redact_error_text(str(exc), secrets=[api_key])
        return {"ok": False, "message": f"LLM request failed: {detail}"}
