"""Build provider-compatible generation requests and enforce model budgets."""

from __future__ import annotations

import logging
from typing import Any

from ..core.config import config
from .capabilities import get_model_limits
from .generation_parameters import (
    clean_reasoning_effort,
    filter_generation_parameters,
    generation_number,
    map_compatible_generation_parameters,
)

logger = logging.getLogger("yuizaki.llm")

_EMPTY_REASONING_RETRY_MIN_TOKENS = 256


def _clean_model_override(model: str | None) -> str | None:
    value = str(model or "").strip()
    return value or None


def _clean_reasoning_effort(reasoning_effort: str | None) -> str | None:
    return clean_reasoning_effort(reasoning_effort)


def _clean_thinking_mode(thinking: str | None) -> str | None:
    value = str(thinking or "").strip().lower()
    return value if value in {"enabled", "disabled"} else None


def _apply_generation_options(
    body: dict[str, Any],
    *,
    model: str | None = None,
    provider: str | None = None,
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
    model_override = _clean_model_override(model)
    if model_override:
        body["model"] = model_override
    elif not body.get("model"):
        body["model"] = config.llm.model
    for field, value in (
        ("temperature", temperature), ("top_p", top_p), ("top_k", top_k),
        ("min_p", min_p), ("frequency_penalty", frequency_penalty),
        ("presence_penalty", presence_penalty), ("repetition_penalty", repetition_penalty),
    ):
        if value is not None:
            body[field] = value
    if reasoning_effort is not None:
        body["reasoning_effort"] = _clean_reasoning_effort(reasoning_effort)
    if thinking is not None:
        body["thinking"] = {"type": _clean_thinking_mode(thinking)}
    effective_provider = provider if provider is not None else config.llm.provider
    filter_generation_parameters(body, effective_provider)
    map_compatible_generation_parameters(body, effective_provider)


def _apply_optional_generation_number(
    body: dict[str, Any],
    field: str,
    value: object,
    *,
    integer: bool = False,
) -> None:
    if value is None:
        return
    numeric = generation_number(field, value)
    if numeric is None:
        body.pop(field, None)
    else:
        body[field] = int(numeric) if integer else numeric


def _apply_config_generation_defaults(body: dict[str, Any]) -> None:
    body["temperature"] = config.llm.temperature
    body["top_p"] = config.llm.top_p
    _apply_optional_generation_number(body, "top_k", getattr(config.llm, "top_k", None), integer=True)
    _apply_optional_generation_number(body, "min_p", getattr(config.llm, "min_p", None))
    _apply_optional_generation_number(body, "frequency_penalty", getattr(config.llm, "frequency_penalty", None))
    _apply_optional_generation_number(body, "presence_penalty", getattr(config.llm, "presence_penalty", None))
    _apply_optional_generation_number(body, "repetition_penalty", getattr(config.llm, "repetition_penalty", None))


def _effective_model_budget(
    model: str | None,
    requested: int | None,
    configured: int,
    limit_key: str,
    *,
    provider: str | None = None,
    log_clamp: bool = True,
) -> int:
    """Clamp a budget only when the selected model has an explicit registry limit."""
    value = max(1, int(requested if requested is not None else configured))
    effective_provider = provider or config.llm.provider
    limit = get_model_limits(effective_provider, model or config.llm.model).get(limit_key)
    if limit is None:
        return value
    if value > limit and log_clamp:
        logger.warning(
            "Clamping LLM %s from %d to registry limit %d for provider=%s model=%s",
            limit_key,
            value,
            limit,
            effective_provider,
            model or config.llm.model,
        )
    return min(value, limit)


def _should_retry_empty_reasoning_response(
    data: dict[str, Any], max_output_tokens: int | None
) -> bool:
    if (
        max_output_tokens is None
        or int(max_output_tokens) >= _EMPTY_REASONING_RETRY_MIN_TOKENS
    ):
        return False

    choices = data.get("choices")
    if not isinstance(choices, list) or not choices:
        return False

    choice = choices[0]
    if not isinstance(choice, dict):
        return False
    if str(choice.get("finish_reason") or "") != "length":
        return False

    message = choice.get("message")
    if not isinstance(message, dict):
        return False
    if str(message.get("content") or "").strip():
        return False
    if message.get("tool_calls"):
        return False

    reasoning_text = str(
        message.get("reasoning_content") or message.get("reasoning") or ""
    ).strip()
    return bool(reasoning_text)
