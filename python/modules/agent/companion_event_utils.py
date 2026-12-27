from __future__ import annotations

import math
import re
from collections.abc import Mapping
from typing import Any

_HIGH_FREQUENCY_EVENT_MARKERS = {
    "token", "tokens", "audio", "audiochunk", "audiobuffer", "frame",
    "avatarframe", "viseme", "speechpartial", "partialtranscript", "streamchunk",
}
_LIFECYCLE_EVENT_SUFFIXES = ("started", "completed", "failed", "cancelled", "interrupted")
_JOB_DATA_MAX_TEXT = 512
_JOB_DATA_MAX_ITEMS = 32
_JOB_DATA_MAX_LIST_ITEMS = 16
_JOB_DATA_MAX_DEPTH = 6
_JOB_DATA_SECRET_PARTS = (
    "api_key", "apikey", "authorization", "bearer", "cookie", "credential",
    "password", "private_key", "secret", "token", "webhook", "raw_audio",
)
_JOB_DATA_SECRET_TEXT_PATTERNS = (
    re.compile(r"(?i)\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}"),
    re.compile(r"(?i)(?:[?&]|\b)(?:api[_-]?key|access[_-]?token|bot[_-]?token|token|password|secret|webhook(?:[_-]?secret)?)\s*[=:]\s*[^&#\s,;]+"),
)


class CompanionJobCapacityError(RuntimeError):
    """Raised when a bounded event log cannot admit a job without losing active state."""


class CompanionPresentationCapacityError(RuntimeError):
    """Raised when a presentation stream cannot be admitted safely."""


class CompanionPresentationStaleEventError(ValueError):
    """Raised for an out-of-order or stale presentation event."""


class CompanionPresentationTerminalError(ValueError):
    """Raised when a terminal presentation stream receives another event."""


def _sanitize_job_data(value: Any, *, depth: int = 0) -> Any:
    """Return a bounded, redacted projection suitable for durable job events."""
    if depth >= _JOB_DATA_MAX_DEPTH:
        return "[TRUNCATED]"
    if isinstance(value, str):
        redacted = value
        for pattern in _JOB_DATA_SECRET_TEXT_PATTERNS:
            redacted = pattern.sub("[REDACTED]", redacted)
        return redacted if len(redacted) <= _JOB_DATA_MAX_TEXT else f"{redacted[:_JOB_DATA_MAX_TEXT - 3]}..."
    if isinstance(value, Mapping):
        entries = list(value.items())
        result: dict[str, Any] = {}
        for raw_key, child in entries[:_JOB_DATA_MAX_ITEMS]:
            key = str(raw_key)[:128]
            normalized = key.lower().replace("-", "_")
            result[key] = (
                "[REDACTED]"
                if any(part in normalized for part in _JOB_DATA_SECRET_PARTS)
                else _sanitize_job_data(child, depth=depth + 1)
            )
        if len(entries) > _JOB_DATA_MAX_ITEMS:
            result["__truncatedItems"] = len(entries) - _JOB_DATA_MAX_ITEMS
        return result
    if isinstance(value, (list, tuple)):
        list_result: list[Any] = [_sanitize_job_data(item, depth=depth + 1) for item in value[:_JOB_DATA_MAX_LIST_ITEMS]]
        if len(value) > _JOB_DATA_MAX_LIST_ITEMS:
            list_result.append(f"[TRUNCATED {len(value) - _JOB_DATA_MAX_LIST_ITEMS} ITEMS]")
        return list_result
    if isinstance(value, (bool, int, float)) or value is None:
        return value
    return _sanitize_job_data(str(value), depth=depth)


class CompanionJobCapacityError(RuntimeError):
    """Raised when a bounded event log cannot admit a job without losing active state."""


class CompanionPresentationCapacityError(RuntimeError):
    """Raised when a presentation stream cannot be admitted safely."""


class CompanionPresentationStaleEventError(ValueError):
    """Raised for an out-of-order or stale presentation event."""


class CompanionPresentationTerminalError(ValueError):
    """Raised when a terminal presentation stream receives another event."""


def _compact_event_name(value: Any) -> str:
    return "".join(character for character in str(value or "").lower() if character.isalnum())


def _is_high_frequency_event(value: Any) -> bool:
    compact = _compact_event_name(value)
    if compact.endswith(_LIFECYCLE_EVENT_SUFFIXES):
        return False
    return any(marker in compact for marker in _HIGH_FREQUENCY_EVENT_MARKERS)


def _int_or_default(value: Any, default: int = 0) -> int:
    if value is None or isinstance(value, bool):
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _normalize_event_timestamp(value: Any) -> float:
    try:
        timestamp = float(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("companion event timestamp must be numeric") from exc
    if not math.isfinite(timestamp):
        raise ValueError("companion event timestamp must be finite")
    return max(0.0, timestamp)
