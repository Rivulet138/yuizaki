from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from typing import Any


def _text(value: Any) -> str:
    return str(value or "").strip()


def _bounded_text(value: Any, limit: int) -> str:
    return _text(value)[:limit]

@dataclass(frozen=True)
class ConnectorMessage:
    connector_id: str
    event_id: str
    session_id: str
    external_user_id: str
    conversation_id: str
    text: str
    reply_target: Mapping[str, str]
    metadata: Mapping[str, Any] = dataclass_field(default_factory=dict)




class MessageConnectorError(RuntimeError):
    def __init__(self, code: str, message: str, *, status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


def _normalize_qq_config(payload: Mapping[str, Any], *, strict: bool = False) -> dict[str, Any]:
    defaults: dict[str, Any] = {
        "mentionRequired": True,
        "prefixes": [],
        "allowedUsers": [],
        "allowedGroups": [],
        "ratePerMinute": 10,
        "maxConcurrent": 2,
    }
    normalized: dict[str, Any] = {}
    for key, default in defaults.items():
        value = payload.get(key, default)
        if isinstance(default, list):
            valid = isinstance(value, list) and all(isinstance(item, str) and item.strip() for item in value)
            value = list(dict.fromkeys(item.strip() for item in value)) if valid else []
        elif isinstance(default, bool):
            valid = isinstance(value, bool)
        else:
            valid = isinstance(value, int) and not isinstance(value, bool) and value > 0
        if not valid and strict:
            raise MessageConnectorError("invalid_qq_config", f"Invalid QQ connector setting: {key}", status_code=422)
        normalized[key] = value if valid else default
    return normalized


