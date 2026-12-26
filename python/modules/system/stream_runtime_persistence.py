"""Persistence and audit helpers for the stream runtime."""

from __future__ import annotations

import json
from collections.abc import Mapping
from copy import deepcopy
from datetime import datetime
from typing import Any

from .stream_moderation import StreamModerationPolicy

_ACTION_LABELS = {
    "stream.status": "读取直播状态",
    "stream.scene_preview": "预览直播场景",
    "stream.scene_switch": "切换直播场景",
    "stream.profile_preview": "读取 OBS 配置档",
    "stream.profile_switch": "切换 OBS 配置档",
    "stream.broadcast_start": "开始直播",
    "stream.broadcast_stop": "结束直播",
    "stream.caption_draft": "生成字幕草稿",
    "stream.chat_send": "发送直播聊天",
    "stream.twitch_subscriptions_sync": "同步 Twitch 事件订阅（staging）",
}

_ACTION_SPECS: dict[str, dict[str, Any]] = {
    "stream.status": {"risk": "low", "reversible": True, "confirmationRequired": False},
    "stream.scene_preview": {"risk": "low", "reversible": True, "confirmationRequired": False},
    "stream.scene_switch": {"risk": "medium", "reversible": True, "confirmationRequired": True},
    "stream.profile_preview": {"risk": "low", "reversible": True, "confirmationRequired": False},
    "stream.profile_switch": {"risk": "medium", "reversible": True, "confirmationRequired": True},
    "stream.broadcast_start": {"risk": "high", "reversible": True, "confirmationRequired": True},
    "stream.broadcast_stop": {"risk": "medium", "reversible": True, "confirmationRequired": True},
    "stream.caption_draft": {"risk": "low", "reversible": True, "confirmationRequired": False},
    "stream.chat_send": {"risk": "medium", "reversible": False, "confirmationRequired": True},
    "stream.twitch_subscriptions_sync": {"risk": "high", "reversible": True, "confirmationRequired": True},
}

_EXTERNAL_ACTIONS = {"stream.scene_switch", "stream.profile_switch", "stream.broadcast_start", "stream.broadcast_stop", "stream.chat_send", "stream.twitch_subscriptions_sync"}

_EVENTS_SCHEMA_VERSION = "yuizaki.stream-events.v1"

_MAX_PERSISTED_EVENTS = 100

_MAX_EVENT_TEXT = 4000

_MAX_EVENT_AUTHOR = 200

_ACTIONS_SCHEMA_VERSION = "yuizaki.stream-actions.v1"

_MAX_PERSISTED_ACTIONS = 200

_MAX_ACTION_REQUEST_ID = 160

_MAX_ACTION_ERROR = 120

_ACTION_STATUSES = {"sending", "known_success", "unknown_effect", "failed"}

_MODERATION_SCHEMA_VERSION = "yuizaki.stream-moderation.v1"


class StreamPersistenceMixin:
    @staticmethod
    def _sanitize_event(raw: Any) -> dict[str, Any] | None:
        if not isinstance(raw, Mapping):
            return None
        if set(raw) - {"eventId", "kind", "text", "author", "receivedAt", "source", "delivered", "externalSideEffects", "draftState", "draftError"}:
            return None
        kind = raw.get("kind")
        text = raw.get("text")
        author = raw.get("author")
        event_id = raw.get("eventId")
        received_at = raw.get("receivedAt")
        if kind not in {"chat", "caption"} or not isinstance(text, str) or not text.strip() or len(text) > _MAX_EVENT_TEXT:
            return None
        if not isinstance(event_id, str) or not event_id.strip() or len(event_id) > 160:
            return None
        if author is not None and (not isinstance(author, str) or len(author) > _MAX_EVENT_AUTHOR):
            return None
        if not isinstance(received_at, str) or len(received_at) > 80:
            return None
        draft_state = str(raw.get("draftState") or "pending").strip().lower()
        if draft_state == "processing":
            draft_state = "pending"  # recover an interrupted claim after restart
        if draft_state not in {"pending", "processing", "generated", "failed"}:
            draft_state = "pending"
        draft_error = raw.get("draftError")
        if draft_error is not None and (not isinstance(draft_error, str) or len(draft_error) > 400):
            draft_error = None
        return {
            "eventId": event_id.strip(),
            "kind": kind,
            "text": text.strip(),
            "author": author.strip() if isinstance(author, str) and author.strip() else None,
            "receivedAt": received_at,
            "source": str(raw.get("source") or "local")[:80],
            "delivered": bool(raw.get("delivered", False)),
            "draftState": draft_state,
            **({"draftError": draft_error} if draft_error else {}),
            "externalSideEffects": False,
        }

    def _load_events(self) -> None:
        path = self._events_path
        if path is None or not path.is_file():
            return
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, TypeError, ValueError, UnicodeError):
            return
        if not isinstance(payload, Mapping) or payload.get("schemaVersion") != _EVENTS_SCHEMA_VERSION:
            return
        raw_events = payload.get("events")
        if not isinstance(raw_events, list):
            return
        for raw in raw_events[-_MAX_PERSISTED_EVENTS:]:
            event = self._sanitize_event(raw)
            if event is not None:
                self._events.append(event)

    def _persist_events_locked(self) -> None:
        path = self._events_path
        if path is None:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "schemaVersion": _EVENTS_SCHEMA_VERSION,
                "events": list(self._events)[-_MAX_PERSISTED_EVENTS:],
            }
            temporary = path.with_suffix(f"{path.suffix}.tmp")
            temporary.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            temporary.replace(path)
        except (OSError, TypeError, ValueError):
            # Event persistence is best-effort; the in-memory queue remains the
            # authoritative live view when a local disk is unavailable.
            return

    @staticmethod
    def _sanitize_action(raw: Any) -> dict[str, Any] | None:
        """Keep action history useful without retaining provider payloads."""
        if not isinstance(raw, Mapping):
            return None
        allowed = {
            "action", "requestId", "at", "status", "outcome",
            "externalSideEffects", "verificationStatus", "errorCode", "confirmed", "draftId",
        }
        if set(raw) - allowed:
            return None
        action = raw.get("action")
        request_id = raw.get("requestId")
        at = raw.get("at")
        status = raw.get("status", raw.get("outcome"))
        if not isinstance(action, str) or action not in set(_ACTION_LABELS) | {"stream.event_enqueue", "stream.takeover"}:
            return None
        if not isinstance(request_id, str) or len(request_id) > _MAX_ACTION_REQUEST_ID:
            return None
        if not isinstance(at, str) or not at or len(at) > 80:
            return None
        if status not in _ACTION_STATUSES:
            return None
        if not isinstance(raw.get("externalSideEffects", False), bool):
            return None
        confirmed = raw.get("confirmed")
        if confirmed is not None and not isinstance(confirmed, bool):
            return None
        verification_status = raw.get("verificationStatus")
        if verification_status is not None and (not isinstance(verification_status, str) or len(verification_status) > 80):
            return None
        error_code = raw.get("errorCode")
        if error_code is not None and (not isinstance(error_code, str) or len(error_code) > _MAX_ACTION_ERROR):
            return None
        draft_id = raw.get("draftId")
        if draft_id is not None and (not isinstance(draft_id, str) or not draft_id.strip() or len(draft_id) > 200):
            return None
        return {
            "action": action,
            "requestId": request_id,
            "at": at,
            "status": status,
            "outcome": status,
            "externalSideEffects": raw.get("externalSideEffects", False),
            **({"confirmed": confirmed} if confirmed is not None else {}),
            **({"draftId": draft_id} if draft_id is not None else {}),
            **({"verificationStatus": verification_status} if verification_status is not None else {}),
            **({"errorCode": error_code} if error_code is not None else {}),
        }

    def _load_actions(self) -> None:
        path = self._actions_path
        if path is None or not path.is_file():
            return
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, TypeError, ValueError, UnicodeError):
            return
        if not isinstance(payload, Mapping) or payload.get("schemaVersion") != _ACTIONS_SCHEMA_VERSION:
            return
        raw_actions = payload.get("actions")
        if not isinstance(raw_actions, list):
            return
        for raw in raw_actions[-_MAX_PERSISTED_ACTIONS:]:
            action = self._sanitize_action(raw)
            if action is not None:
                self._actions.append(action)

    @staticmethod
    def _parse_action_timestamp(value: object) -> float | None:
        if not isinstance(value, str) or not value:
            return None
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
        except (TypeError, ValueError, OverflowError, OSError):
            return None

    def _load_moderation_policy(self, override: Mapping[str, Any] | None) -> StreamModerationPolicy:
        payload: Mapping[str, Any] = {}
        path = self._moderation_path
        if override is None and path is not None and path.is_file():
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(raw, Mapping) and raw.get("schemaVersion") == _MODERATION_SCHEMA_VERSION:
                    candidate = raw.get("policy")
                    if isinstance(candidate, Mapping):
                        payload = candidate
            except (OSError, TypeError, ValueError, UnicodeError):
                payload = {}
        if override is not None:
            payload = override
        try:
            return StreamModerationPolicy.from_mapping(payload)
        except (TypeError, ValueError):
            # A malformed local file must not disable the safety layer.
            return StreamModerationPolicy()

    def _persist_moderation_locked(self, policy: StreamModerationPolicy) -> bool:
        path = self._moderation_path
        if path is None:
            return True
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = {"schemaVersion": _MODERATION_SCHEMA_VERSION, "policy": policy.snapshot()}
            temporary = path.with_suffix(f"{path.suffix}.tmp")
            temporary.write_text(json.dumps(payload, ensure_ascii=True, separators=(",", ":")), encoding="utf-8")
            temporary.replace(path)
            return True
        except (OSError, TypeError, ValueError):
            return False

    def _persist_actions_locked(self) -> bool:
        path = self._actions_path
        if path is None:
            return True
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "schemaVersion": _ACTIONS_SCHEMA_VERSION,
                "actions": list(self._actions)[-_MAX_PERSISTED_ACTIONS:],
            }
            temporary = path.with_suffix(f"{path.suffix}.tmp")
            temporary.write_text(json.dumps(payload, ensure_ascii=True, separators=(",", ":")), encoding="utf-8")
            temporary.replace(path)
            return True
        except (OSError, TypeError, ValueError):
            return False

    def _record_action_locked(
        self,
        audit: Mapping[str, Any],
        *,
        require_persistence: bool = False,
    ) -> bool:
        normalized = self._sanitize_action(audit)
        if normalized is None:
            raise ValueError("invalid stream action audit")
        previous = deepcopy(self._state.get("lastAction"))
        self._actions.append(normalized)
        if not self._persist_actions_locked():
            if require_persistence:
                if self._actions and self._actions[-1] == normalized:
                    self._actions.pop()
                self._state["lastAction"] = previous
                raise RuntimeError("stream action audit persistence is unavailable")
            self._state["lastAction"] = deepcopy(normalized)
            return False
        self._state["lastAction"] = deepcopy(normalized)
        return True

