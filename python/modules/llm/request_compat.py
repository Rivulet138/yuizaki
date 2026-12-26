"""Request-field compatibility helpers for LLM provider APIs."""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable, Mapping
from typing import Any

from ..pet_control import build_pet_control_response_format
from .context_window import message_content_to_text

logger = logging.getLogger("yuizaki.llm")

_OPTIONAL_GENERATION_FIELDS = (
    "thinking",
    "enable_thinking",
    "output_config",
    "reasoning_effort",
    "repeat_penalty",
    "temperature",
    "top_p",
    "top_k",
    "min_p",
    "frequency_penalty",
    "presence_penalty",
    "repetition_penalty",
)
_GENERATION_COMPAT_MAX_RETRIES = len(_OPTIONAL_GENERATION_FIELDS) + 1
_STRUCTURED_OUTPUT_FIELD_MARKERS = (
    "response_format",
    "json_schema",
    "strict",
    "schema",
)
_UNSUPPORTED_FIELD_MARKERS = (
    "unsupported",
    "not support",
    "not supported",
    "unrecognized",
    "unknown",
    "extra inputs",
    "extra_forbidden",
    "not permitted",
    "unavailable",
    "not available",
    "invalid parameter",
)
_UNSUPPORTED_MULTIMODAL_MARKERS = (
    "image",
    "image_url",
    "vision",
    "visual",
    "multimodal",
    "multi-modal",
    "content type",
    "content block",
    "base64",
)
_GENERIC_GENERATION_FIELD_MARKERS = (
    "parameter",
    "param",
    "field",
    "extra input",
    "extra_forbidden",
    "not permitted",
)

_SECRET_TEXT_PATTERNS = (
    (
        re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{8,}"),
        "Bearer <redacted>",
    ),
    (
        re.compile(
            r"(?i)(authorization\s*[:=]\s*)(?:Bearer\s+)?[A-Za-z0-9._~+/=-]{8,}"
        ),
        r"\1<redacted>",
    ),
    (
        re.compile(r"(?i)((?:api[_-]?key|token|secret|password)\s*[:=]\s*)[^\s,;}\]]+"),
        r"\1<redacted>",
    ),
    (
        re.compile(
            r"(?i)([\"'](?:api[_-]?key|token|secret|password)[\"']\s*:\s*[\"'])[^\"']+([\"'])"
        ),
        r"\1<redacted>\2",
    ),
    (
        re.compile(r"\b(?:sk|sk-proj|sess|qk)-[A-Za-z0-9_-]{8,}\b"),
        "<redacted>",
    ),
)


def redact_error_text(
    text: str, limit: int | None = None, secrets: Iterable[str] = ()
) -> str:
    redacted = str(text or "")
    for secret in sorted(
        {str(item).strip() for item in secrets if str(item).strip()},
        key=len,
        reverse=True,
    ):
        redacted = redacted.replace(secret, "<redacted>")
    for pattern, replacement in _SECRET_TEXT_PATTERNS:
        redacted = pattern.sub(replacement, redacted)
    if limit is not None:
        return redacted[:limit]
    return redacted


def _mentions_field(text: str, field: str) -> bool:
    field_text = field.lower()
    variants = {
        field_text,
        field_text.replace("_", " "),
        f'"{field_text}"',
        f"'{field_text}'",
    }
    return any(variant in text for variant in variants)


def _looks_like_unsupported_field_error(text: str) -> bool:
    return any(marker in text for marker in _UNSUPPORTED_FIELD_MARKERS)


def _looks_like_generic_generation_field_error(text: str) -> bool:
    return any(marker in text for marker in _GENERIC_GENERATION_FIELD_MARKERS)


def _generation_compat_retry_body(
    body: dict[str, Any], response_text: str
) -> dict[str, Any] | None:
    """Return a safer OpenAI-compatible payload when a provider rejects optional knobs."""
    text = response_text.lower()
    if not _looks_like_unsupported_field_error(text):
        return None

    retry_body = dict(body)
    changed_fields: list[str] = []

    for field in _OPTIONAL_GENERATION_FIELDS:
        if field in retry_body and _mentions_field(text, field):
            retry_body.pop(field, None)
            changed_fields.append(field)

    if (
        not changed_fields
        and _looks_like_generic_generation_field_error(text)
        and any(field in retry_body for field in _OPTIONAL_GENERATION_FIELDS)
    ):
        for field in _OPTIONAL_GENERATION_FIELDS:
            if field in retry_body:
                retry_body.pop(field, None)
                changed_fields.append(field)

    if "max_tokens" in retry_body and _mentions_field(text, "max_tokens"):
        value = retry_body.pop("max_tokens")
        if "max_completion_tokens" in text:
            retry_body["max_completion_tokens"] = value
            changed_fields.append("max_tokens->max_completion_tokens")
        else:
            changed_fields.append("max_tokens")

    if not changed_fields:
        return None

    logger.warning(
        "Retrying LLM request after upstream rejected generation field(s): %s",
        ", ".join(changed_fields),
    )
    return retry_body


def _structured_output_compat_retry_body(
    body: dict[str, Any], response_text: str
) -> dict[str, Any] | None:
    """Return payload without strict structured output when the provider rejects it."""
    if "response_format" not in body:
        return None
    text = response_text.lower()
    if not _looks_like_unsupported_field_error(text):
        return None
    if not any(
        _mentions_field(text, field) for field in _STRUCTURED_OUTPUT_FIELD_MARKERS
    ):
        return None

    retry_body = dict(body)
    retry_body.pop("response_format", None)
    logger.warning(
        "Retrying LLM request without structured response_format after upstream rejection: %s",
        redact_error_text(response_text, limit=240),
    )
    return retry_body


def _content_has_multimodal_blocks(content: Any) -> bool:
    if not isinstance(content, list):
        return False
    return any(
        isinstance(block, Mapping)
        and block.get("type") in {"image_url", "image", "input_image"}
        for block in content
    )


def _messages_have_multimodal_blocks(messages: Any) -> bool:
    if not isinstance(messages, list):
        return False
    return any(
        isinstance(message, Mapping)
        and _content_has_multimodal_blocks(message.get("content"))
        for message in messages
    )


def _looks_like_unsupported_multimodal_error(text: str) -> bool:
    lowered = text.lower()
    if not any(marker in lowered for marker in _UNSUPPORTED_MULTIMODAL_MARKERS):
        return False
    return _looks_like_unsupported_field_error(lowered) or any(
        marker in lowered
        for marker in ("invalid", "not allowed", "only supported", "not compatible")
    )


def _strip_multimodal_content(content: Any) -> str:
    text = message_content_to_text(content).strip()
    notice = (
        "[Live screen frame omitted: the configured model or provider rejected image input. "
        "Do not infer visual details from pixels in this response.]"
    )
    return f"{text}\n\n{notice}".strip() if text else notice


def _multimodal_compat_retry_body(
    body: dict[str, Any], response_text: str
) -> dict[str, Any] | None:
    if not _looks_like_unsupported_multimodal_error(response_text):
        return None
    messages = body.get("messages")
    if not _messages_have_multimodal_blocks(messages):
        return None

    retry_body = dict(body)
    retry_messages: list[dict[str, Any]] = []
    for message in messages if isinstance(messages, list) else []:
        if not isinstance(message, Mapping):
            continue
        next_message = dict(message)
        content = next_message.get("content")
        if _content_has_multimodal_blocks(content):
            next_message["content"] = _strip_multimodal_content(content)
        retry_messages.append(next_message)
    retry_body["messages"] = retry_messages
    logger.warning(
        "Retrying LLM request without image content after upstream rejected multimodal input: %s",
        redact_error_text(response_text, limit=240),
    )
    return retry_body


def _apply_pet_control_response_format(
    body: dict[str, Any], pet_control_context: dict[str, Any] | None
) -> None:
    if pet_control_context:
        body["response_format"] = build_pet_control_response_format(pet_control_context)
