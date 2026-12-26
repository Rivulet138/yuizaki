from __future__ import annotations

import hashlib
from collections.abc import Mapping
from dataclasses import asdict, is_dataclass
from typing import Any, cast

from modules.agent.context import AutonomyMode, coerce_autonomy_mode
from modules.agent.response_profile import ResponseMode, normalize_response_mode

JsonDict = dict[str, object]

def _coerce_autonomy_mode(value: object) -> AutonomyMode:
    return coerce_autonomy_mode(value)


def _as_text(value: object, default: str = "") -> str:
    return value if isinstance(value, str) else default




def _as_int(value: object, default: int) -> int:
    if not isinstance(value, (str, int, float)):
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _optional_int(value: object) -> int | None:
    if value is None:
        return None
    if not isinstance(value, (str, int, float)):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _optional_float(value: object) -> float | None:
    if value is None:
        return None
    if not isinstance(value, (str, int, float)):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _as_float(value: object, default: float) -> float:
    if not isinstance(value, (str, int, float)):
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _as_json_dict(value: object) -> JsonDict:
    if not isinstance(value, Mapping):
        return {}
    return {str(key): item for key, item in cast(Mapping[object, object], value).items()}


def _request_option(data: JsonDict, key: str) -> object:
    chat_options = _as_json_dict(data.get("chat_options"))
    if key in chat_options:
        return chat_options.get(key)
    return data.get(key)


def _request_prompt_profile(data: JsonDict) -> JsonDict | None:
    profile = _as_json_dict(_request_option(data, "prompt_profile"))
    prompt_mode = _as_text(_request_option(data, "prompt_mode")).strip()
    profile_mode = _as_text(profile.get("mode")).strip()
    if profile_mode not in {"auto", "work", "daily"} and prompt_mode in {"auto", "work", "daily"}:
        profile = dict(profile)
        profile["mode"] = prompt_mode
    return profile or None


def _optional_bool(value: object) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in {"1", "true", "yes", "on", "enable", "enabled"}:
            return True
        if lowered in {"0", "false", "no", "off", "disable", "disabled"}:
            return False
    return None


def _request_tts_enabled(data: JsonDict) -> bool:
    return _optional_bool(_request_option(data, "tts_enabled")) is not False


def _request_response_mode(data: JsonDict) -> ResponseMode:
    return normalize_response_mode(_request_option(data, "response_mode"))


def _prompt_mode(profile: JsonDict | None) -> str | None:
    if not profile:
        return None
    mode = _as_text(profile.get("mode")).strip().lower()
    return mode if mode in {"auto", "work", "daily"} else None


def _as_messages(value: object) -> list[dict[str, str]]:
    if not isinstance(value, list):
        return []
    messages: list[dict[str, str]] = []
    for item in cast(list[object], value):
        if not isinstance(item, Mapping):
            continue
        raw_item = cast(Mapping[object, object], item)
        role = raw_item.get("role")
        content = raw_item.get("content")
        if isinstance(role, str) and isinstance(content, str):
            messages.append({"role": role, "content": content})
    return messages


def _event_payload(data: object) -> JsonDict:
    if isinstance(data, Mapping):
        return {str(key): value for key, value in cast(Mapping[object, object], data).items()}
    if is_dataclass(data) and not isinstance(data, type):
        return {
            str(key): value
            for key, value in cast(Mapping[str, object], asdict(data)).items()
            if value is not None
        }
    return {}


def _generation_identity(generation: object | None) -> JsonDict:
    if generation is None:
        return {}
    return {
        "generation_id": _as_text(getattr(generation, "generation_id", "")),
        "turn_id": _as_text(getattr(generation, "turn_id", "")),
        "request_id": _as_text(getattr(generation, "request_id", "")),
        **({"conversation_id": _as_text(getattr(generation, "conversation_id", ""))} if _as_text(getattr(generation, "conversation_id", "")) else {}),
        **({"operation_id": _as_text(getattr(generation, "operation_id", ""))} if _as_text(getattr(generation, "operation_id", "")) else {}),
        **({"run_id": _as_text(getattr(generation, "run_id", ""))} if _as_text(getattr(generation, "run_id", "")) else {}),
        "step_index": max(0, _as_int(getattr(generation, "step_index", 0), 0)),
        "interruption_epoch": _as_int(getattr(generation, "interruption_epoch", 0), 0),
        "version": _as_int(getattr(generation, "envelope_version", 1), 1),
    }


def _request_identity(data: Mapping[str, object], session_id: str) -> JsonDict:
    identity = {
        "session_id": session_id,
        "generation_id": _as_text(data.get("generation_id")),
        "turn_id": _as_text(data.get("turn_id")),
        "request_id": _as_text(data.get("request_id")),
        "interruption_epoch": _as_int(data.get("interruption_epoch"), 0),
        "version": _as_int(data.get("version"), 1),
    }
    for source_key, target_key in (("conversation_id", "conversation_id"), ("operation_id", "operation_id"), ("run_id", "run_id")):
        value = _as_text(data.get(source_key)).strip()
        if value:
            identity[target_key] = value
    step_index = data.get("step_index")
    if isinstance(step_index, int) and step_index >= 0:
        identity["step_index"] = step_index
    return identity


def _agent_result_payload(
    envelope: object,
    session_id: str,
    identity: Mapping[str, object] | None = None,
) -> JsonDict:
    return {**_event_payload(envelope), "session_id": session_id, **(identity or {})}


def _proactive_session_id(
    workspace_id: str,
    plugin_id: str,
    caller_session_id: str,
) -> str:
    digest = hashlib.sha256()
    for component in (workspace_id, plugin_id, caller_session_id):
        encoded = component.strip().encode("utf-8")
        digest.update(len(encoded).to_bytes(8, "big"))
        digest.update(encoded)
    return f"plugin:{digest.hexdigest()}"
