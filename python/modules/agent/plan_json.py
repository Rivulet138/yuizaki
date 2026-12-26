"""Strict JSON encoding helpers used by the agent plan contract."""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from typing import Any


class PlanValidationError(ValueError):
    """Raised when a plan cannot be safely executed."""


def _strict_json_value(value: Any, *, path: str) -> Any:
    if value is None or isinstance(value, (bool, str)):
        if isinstance(value, str):
            try:
                value.encode("utf-8")
            except UnicodeEncodeError as exc:
                raise PlanValidationError(f"{path} contains invalid UTF-8 text") from exc
        return value
    if type(value) is int:
        return value
    if type(value) is float:
        if not math.isfinite(value):
            raise PlanValidationError(f"{path} contains a non-finite number")
        return value
    if isinstance(value, Mapping):
        normalized: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise PlanValidationError(f"{path} contains a non-string object key")
            normalized[key] = _strict_json_value(item, path=f"{path}.{key}")
        return normalized
    if isinstance(value, list):
        return [
            _strict_json_value(item, path=f"{path}[{index}]")
            for index, item in enumerate(value)
        ]
    raise PlanValidationError(
        f"{path} contains a non-JSON value of type {type(value).__name__}"
    )


def canonical_json_bytes(value: Any, *, path: str = "value") -> bytes:
    """Encode a strict JSON value into deterministic UTF-8 bytes."""

    normalized = _strict_json_value(value, path=path)
    try:
        text = json.dumps(
            normalized,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        )
        return text.encode("utf-8")
    except (TypeError, ValueError, UnicodeEncodeError) as exc:
        raise PlanValidationError(f"{path} is not strict canonical JSON") from exc


def strict_json_loads(value: str | bytes, *, path: str = "value") -> Any:
    """Decode strict JSON, rejecting extensions and duplicate object keys."""

    def reject_constant(constant: str) -> None:
        raise ValueError(f"non-finite number {constant}")

    def object_from_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, item in pairs:
            if key in result:
                raise ValueError(f"duplicate object key {key!r}")
            result[key] = item
        return result

    try:
        text = value.decode("utf-8", errors="strict") if isinstance(value, bytes) else value
        decoded = json.loads(
            text,
            parse_constant=reject_constant,
            object_pairs_hook=object_from_pairs,
        )
    except (TypeError, ValueError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PlanValidationError(f"{path} is not strict JSON") from exc
    return _strict_json_value(decoded, path=path)


