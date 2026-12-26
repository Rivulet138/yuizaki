"""Inbound Twitch stream events with compatibility exports for Twitch clients.

EventSub requests and received IRC lines are verified and normalized here. The
provider clients are implemented in ``stream_platform_clients``.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import math
import time
from collections import deque
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from threading import RLock
from typing import Any

from .stream_platform_clients import (
    _EVENTSUB_SUBSCRIPTION_SET,
    _EVENTSUB_SUBSCRIPTION_TYPES,
    TWITCH_CHAT_ENDPOINT,
    InMemoryTwitchSubscriptionProvider,
    TwitchChatAdapter,
    TwitchEventSubError,
    TwitchHelixSubscriptionProvider,
    TwitchSubscriptionProvider,
)

__all__ = [
    "TWITCH_CHAT_ENDPOINT",
    "_EVENTSUB_SUBSCRIPTION_SET",
    "_EVENTSUB_SUBSCRIPTION_TYPES",
    "InMemoryTwitchSubscriptionProvider",
    "TwitchChatAdapter",
    "TwitchEventIngress",
    "TwitchEventSubError",
    "TwitchHelixSubscriptionProvider",
    "TwitchSubscriptionProvider",
]

MAX_EVENTSUB_BODY_BYTES = 512 * 1024
MAX_MESSAGE_ID_LENGTH = 256
_TWITCH_STATE_SCHEMA = "yuizaki.twitch-state.v1"


class TwitchEventIngress:
    """Verify and normalize Twitch EventSub notifications and IRC messages."""

    def __init__(
        self,
        secret: str | None,
        enqueue_event: Callable[[dict[str, Any]], Any],
        *,
        max_age_seconds: int = 600,
        max_events_per_minute: int = 120,
        state_path: str | Path | None = None,
        subscription_provider: TwitchSubscriptionProvider | None = None,
    ) -> None:
        self.secret = (secret or "").strip()
        self.enqueue_event = enqueue_event
        self.max_age_seconds = max(30, min(int(max_age_seconds), 900))
        self.max_events_per_minute = max(10, min(int(max_events_per_minute), 1000))
        self._seen_message_ids: dict[str, float] = {}
        self._seen_lock = RLock()
        self._event_times: deque[float] = deque()
        self._throttled_events = 0
        self._revoked = False
        self._revocation_count = 0
        self._last_event_at: str | None = None
        self._last_message_id: str | None = None
        self._desired_subscriptions: list[str] = []
        self._active_subscriptions: list[dict[str, str]] = []
        self._last_sync_at: str | None = None
        self._last_sync_error: str | None = None
        self._subscription_provider = subscription_provider
        self._state_path = Path(state_path) if state_path is not None else None
        self._load_state()

    def _load_state(self) -> None:
        path = self._state_path
        if path is None or not path.is_file():
            return
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, TypeError, ValueError, UnicodeError):
            return
        if not isinstance(payload, Mapping) or payload.get("schemaVersion") != _TWITCH_STATE_SCHEMA:
            return
        with self._seen_lock:
            self._revoked = payload.get("revoked") is True
            try:
                self._revocation_count = max(0, int(payload.get("revocationCount") or 0))
            except (TypeError, ValueError, OverflowError):
                self._revocation_count = 0
            last_event = payload.get("lastEventAt")
            self._last_event_at = str(last_event).strip()[:80] if isinstance(last_event, str) and last_event.strip() else None
            last_message = payload.get("lastMessageId")
            self._last_message_id = str(last_message).strip()[:MAX_MESSAGE_ID_LENGTH] if isinstance(last_message, str) and last_message.strip() else None
            raw_subscriptions = payload.get("desiredSubscriptions")
            if isinstance(raw_subscriptions, list):
                self._desired_subscriptions = self._sanitize_subscription_types(raw_subscriptions)
            raw_active = payload.get("activeSubscriptions")
            if isinstance(raw_active, list):
                self._active_subscriptions = self._sanitize_subscription_records(raw_active)
            last_sync = payload.get("lastSyncAt")
            self._last_sync_at = str(last_sync).strip()[:80] if isinstance(last_sync, str) and last_sync.strip() else None
            last_error = payload.get("lastSyncError")
            self._last_sync_error = str(last_error).strip()[:160] if isinstance(last_error, str) and last_error.strip() else None

    def _persist_state_locked(self) -> None:
        path = self._state_path
        if path is None:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            temporary = path.with_suffix(f"{path.suffix}.tmp")
            temporary.write_text(
                json.dumps(
                    {
                        "schemaVersion": _TWITCH_STATE_SCHEMA,
                        "revoked": self._revoked,
                        "revocationCount": self._revocation_count,
                        "lastEventAt": self._last_event_at,
                        "lastMessageId": self._last_message_id,
                        "desiredSubscriptions": list(self._desired_subscriptions),
                        "activeSubscriptions": list(self._active_subscriptions),
                        "lastSyncAt": self._last_sync_at,
                        "lastSyncError": self._last_sync_error,
                    },
                    ensure_ascii=False,
                    separators=(",", ":"),
                ),
                encoding="utf-8",
            )
            temporary.replace(path)
        except (OSError, TypeError, ValueError):
            return

    def configure_secret(self, secret: str | None) -> None:
        """Update the EventSub signing secret without exposing it in state."""
        with self._seen_lock:
            self.secret = str(secret or "").strip()

    def configure_subscription_provider(self, provider: TwitchSubscriptionProvider | None) -> None:
        """Swap the explicit subscription provider without changing local plan state."""
        with self._seen_lock:
            self._subscription_provider = provider

    def snapshot(self) -> dict[str, Any]:
        with self._seen_lock:
            provider = self._subscription_provider
            provider_name = str(getattr(provider, "name", "provider") or "provider")[:80] if provider is not None else None
            active_types = []
            for item in self._active_subscriptions:
                item_type = item.get("type")
                if item_type and item_type not in active_types:
                    active_types.append(item_type)
            return {
                "inboundRateLimitPerMinute": self.max_events_per_minute,
                "throttledEvents": self._throttled_events,
                "revoked": self._revoked,
                "revocationCount": self._revocation_count,
                "connectionStatus": "revoked" if self._revoked else "configured" if self.secret else "unconfigured",
                "lastEventAt": self._last_event_at,
                "subscriptionPlan": {
                    "status": (
                        "revoked" if self._revoked
                        else "synced" if provider is not None and self._desired_subscriptions and set(self._desired_subscriptions) == set(active_types) and not self._last_sync_error
                        else "planned" if self._desired_subscriptions and self.secret
                        else "not_planned" if self.secret
                        else "unconfigured"
                    ),
                    "management": provider_name or "local_only",
                    "remoteSyncAvailable": provider is not None,
                    "desired": list(self._desired_subscriptions),
                    "active": active_types,
                    "lastSyncAt": self._last_sync_at,
                    "lastError": self._last_sync_error or ("remote_management_not_configured" if self._desired_subscriptions and provider is None else None),
                    "externalSideEffects": False,
                },
            }

    @property
    def subscription_provider_configured(self) -> bool:
        return self._subscription_provider is not None

    @staticmethod
    def _sanitize_subscription_types(values: list[Any]) -> list[str]:
        """Normalize a bounded, ordered EventSub subscription plan."""
        normalized: list[str] = []
        for value in values[:10]:
            if not isinstance(value, str):
                continue
            item = value.strip().lower()
            if item in _EVENTSUB_SUBSCRIPTION_SET and item not in normalized:
                normalized.append(item)
        return normalized

    def configure_subscriptions(self, subscriptions: Any) -> dict[str, Any]:
        """Persist a local EventSub plan without contacting Twitch."""
        if not isinstance(subscriptions, list) or isinstance(subscriptions, bool):
            raise TwitchEventSubError("EventSub subscriptions must be a list")
        if len(subscriptions) > 10:
            raise TwitchEventSubError("EventSub subscription plan is too large")
        if any(not isinstance(item, str) for item in subscriptions):
            raise TwitchEventSubError("EventSub subscription types must be strings")
        unknown = [item.strip().lower() for item in subscriptions if item.strip().lower() not in _EVENTSUB_SUBSCRIPTION_SET]
        if unknown:
            raise TwitchEventSubError(f"unsupported EventSub subscription type: {unknown[0]}")
        with self._seen_lock:
            self._desired_subscriptions = self._sanitize_subscription_types(subscriptions)
            self._persist_state_locked()
            snapshot = self.snapshot()
        return {**snapshot, "externalSideEffects": False}

    @staticmethod
    def _sanitize_subscription_records(values: list[Any]) -> list[dict[str, str]]:
        records: list[dict[str, str]] = []
        seen_ids: set[str] = set()
        for value in values[:20]:
            if not isinstance(value, Mapping):
                continue
            subscription_id = value.get("id")
            subscription_type = value.get("type")
            if not isinstance(subscription_id, str) or not isinstance(subscription_type, str):
                continue
            subscription_id = subscription_id.strip()
            subscription_type = subscription_type.strip().lower()
            if not subscription_id or len(subscription_id) > 160 or subscription_id in seen_ids or subscription_type not in _EVENTSUB_SUBSCRIPTION_SET:
                continue
            seen_ids.add(subscription_id)
            records.append({"id": subscription_id, "type": subscription_type})
        return records

    def _provider_subscriptions(self) -> list[dict[str, str]]:
        provider = self._subscription_provider
        if provider is None:
            raise TwitchEventSubError("Twitch subscription provider is not configured")
        try:
            raw = provider.list_subscriptions()
        except Exception as exc:
            raise RuntimeError(f"subscription provider list failed: {type(exc).__name__}") from exc
        if not isinstance(raw, list):
            raise TypeError("subscription provider returned an invalid list")
        records = self._sanitize_subscription_records(raw)
        if len(records) != len(raw):
            raise RuntimeError("subscription provider returned invalid subscription metadata")
        return records

    def preview_subscription_sync(self) -> dict[str, Any]:
        with self._seen_lock:
            desired = list(self._desired_subscriptions)
            provider = self._subscription_provider
        if provider is None:
            return {
                "available": False,
                "provider": None,
                "desired": desired,
                "active": [],
                "toCreate": desired,
                "toDelete": [],
                "reason": "subscription_provider_not_configured",
                "externalSideEffects": False,
            }
        active = self._provider_subscriptions()
        active_types = {item["type"] for item in active}
        desired_set = set(desired)
        return {
            "available": True,
            "provider": str(getattr(provider, "name", "provider") or "provider")[:80],
            "desired": desired,
            "active": active,
            "toCreate": [item for item in desired if item not in active_types],
            "toDelete": [item for item in active if item["type"] not in desired_set],
            "externalSideEffects": False,
        }

    def sync_subscription_plan(self) -> dict[str, Any]:
        provider = self._subscription_provider
        if provider is None:
            raise TwitchEventSubError("Twitch subscription provider is not configured")
        plan = self.preview_subscription_sync()
        created: list[dict[str, str]] = []
        deleted: list[dict[str, str]] = []
        try:
            for subscription_type in plan["toCreate"]:
                result = provider.create_subscription(subscription_type)
                records = self._sanitize_subscription_records([result])
                if len(records) != 1 or records[0]["type"] != subscription_type:
                    raise RuntimeError("subscription provider returned invalid create metadata")
                created.append(records[0])
            for item in plan["toDelete"]:
                result = provider.delete_subscription(item["id"])
                records = self._sanitize_subscription_records([result])
                if len(records) != 1 or records[0]["id"] != item["id"]:
                    raise RuntimeError("subscription provider returned invalid delete metadata")
                deleted.append(records[0])
            active = self._provider_subscriptions()
        except Exception as exc:
            with self._seen_lock:
                self._last_sync_error = type(exc).__name__[:160]
                self._persist_state_locked()
            if isinstance(exc, TwitchEventSubError):
                raise
            raise RuntimeError(f"subscription sync failed: {type(exc).__name__}") from exc
        with self._seen_lock:
            self._active_subscriptions = active
            self._last_sync_at = datetime.now(UTC).isoformat()
            self._last_sync_error = None
            self._persist_state_locked()
            snapshot = self.snapshot()
        return {
            "provider": str(getattr(provider, "name", "provider") or "provider")[:80],
            "created": created,
            "deleted": deleted,
            "subscriptionPlan": snapshot["subscriptionPlan"],
            "externalSideEffects": True,
        }

    def reset_revocation(self) -> dict[str, Any]:
        """Clear the local revocation marker after the user reconfigures Twitch."""
        with self._seen_lock:
            self._revoked = False
            self._persist_state_locked()
            return self.snapshot()

    @staticmethod
    def _header(headers: Mapping[str, Any], name: str) -> str:
        wanted = name.lower()
        for key, value in headers.items():
            if str(key).lower() == wanted:
                return str(value or "").strip()
        return ""

    def verify(self, raw_body: bytes, headers: Mapping[str, Any], *, now: float | None = None) -> str:
        if not isinstance(raw_body, bytes):
            raise TwitchEventSubError("EventSub body must be bytes")
        if len(raw_body) > MAX_EVENTSUB_BODY_BYTES:
            raise TwitchEventSubError("EventSub body is too large")
        if not self.secret:
            raise TwitchEventSubError("Twitch EventSub secret is not configured")
        message_id = self._header(headers, "Twitch-Eventsub-Message-Id")
        timestamp = self._header(headers, "Twitch-Eventsub-Message-Timestamp")
        signature = self._header(headers, "Twitch-Eventsub-Message-Signature")
        if not message_id or not timestamp or not signature:
            raise TwitchEventSubError("required Twitch EventSub headers are missing")
        if len(message_id) > MAX_MESSAGE_ID_LENGTH:
            raise TwitchEventSubError("Twitch EventSub message id is too long")
        try:
            parsed = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                raise ValueError("timestamp must include timezone")
            parsed_timestamp = parsed.timestamp()
        except (TypeError, ValueError, OverflowError) as exc:
            raise TwitchEventSubError("invalid Twitch EventSub timestamp") from exc
        try:
            current = time.time() if now is None else float(now)
        except (TypeError, ValueError, OverflowError) as exc:
            raise TwitchEventSubError("invalid verification clock") from exc
        if not math.isfinite(current) or not math.isfinite(parsed_timestamp):
            raise TwitchEventSubError("invalid Twitch EventSub timestamp")
        if abs(current - parsed_timestamp) > self.max_age_seconds:
            raise TwitchEventSubError("Twitch EventSub timestamp is expired")
        digest = hmac.new(
            self.secret.encode("utf-8"),
            message_id.encode("utf-8") + timestamp.encode("utf-8") + raw_body,
            hashlib.sha256,
        ).hexdigest()
        expected = f"sha256={digest}"
        if not hmac.compare_digest(expected, signature):
            raise TwitchEventSubError("invalid Twitch EventSub signature")
        return message_id

    def ingest_eventsub(self, raw_body: bytes, headers: Mapping[str, Any]) -> dict[str, Any]:
        message_id = self.verify(raw_body, headers)
        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise TwitchEventSubError("EventSub body must be valid JSON") from exc
        if not isinstance(payload, dict):
            raise TwitchEventSubError("EventSub body must be an object")
        message_type = self._header(headers, "Twitch-Eventsub-Message-Type").lower()
        if message_type == "webhook_callback_verification":
            challenge = payload.get("challenge")
            if not isinstance(challenge, str) or not challenge:
                raise TwitchEventSubError("EventSub challenge is missing")
            return {"challenge": challenge, "accepted": True, "externalSideEffects": False}
        if message_type == "revocation":
            with self._seen_lock:
                self._revoked = True
                self._revocation_count += 1
                self._last_event_at = datetime.now(UTC).isoformat()
                self._last_message_id = message_id
                self._persist_state_locked()
            return {"accepted": True, "revoked": True, "messageId": message_id, "externalSideEffects": False}
        if message_type != "notification":
            raise TwitchEventSubError("unsupported Twitch EventSub message type")
        # Twitch retries notifications.  A message id is claimed before queueing
        # so a transient caller retry cannot duplicate a local event.
        with self._seen_lock:
            if message_id in self._seen_message_ids:
                return {"accepted": True, "duplicate": True, "messageId": message_id, "externalSideEffects": False}
            self._seen_message_ids[message_id] = time.time()
        if not self._claim_event_slot():
            with self._seen_lock:
                self._throttled_events += 1
            self._prune_seen()
            return {
                "accepted": True,
                "messageId": message_id,
                "throttled": True,
                "queued": False,
                "externalSideEffects": False,
            }
        raw_event = payload.get("event")
        event: Mapping[str, Any] = raw_event if isinstance(raw_event, Mapping) else {}
        raw_subscription = payload.get("subscription")
        subscription: Mapping[str, Any] = raw_subscription if isinstance(raw_subscription, Mapping) else {}
        normalized = self._normalize_event(str(subscription.get("type") or ""), event)
        with self._seen_lock:
            self._last_event_at = datetime.now(UTC).isoformat()
            self._last_message_id = message_id
            self._persist_state_locked()
        queued = None
        if normalized is not None:
            queued = self.enqueue_event({"kind": "chat", "text": normalized["text"], "author": normalized["author"], "source": "twitch"})
        self._prune_seen()
        return {
            "accepted": True,
            "messageId": message_id,
            "subscriptionType": subscription.get("type"),
            "normalized": normalized,
            "queued": queued is not None,
            "event": queued.get("event") if isinstance(queued, dict) else None,
            "externalSideEffects": False,
        }

    def _prune_seen(self) -> None:
        cutoff = time.time() - max(self.max_age_seconds, 900)
        with self._seen_lock:
            self._seen_message_ids = {key: value for key, value in self._seen_message_ids.items() if value >= cutoff}

    @staticmethod
    def _normalize_event(subscription_type: str, event: Mapping[str, Any]) -> dict[str, str] | None:
        if subscription_type == "channel.chat.message":
            text = event.get("message", {}).get("text") if isinstance(event.get("message"), dict) else event.get("text")
            author = event.get("chatter_user_name") or event.get("user_name") or "twitch"
            if isinstance(text, str) and text.strip():
                return {"kind": "chat", "text": text.strip(), "author": str(author)}
        if subscription_type == "channel.follow":
            author = str(event.get("user_name") or "twitch")
            return {"kind": "chat", "text": f"{author} 关注了频道", "author": author}
        if subscription_type == "channel.subscribe":
            author = str(event.get("user_name") or "twitch")
            tier = str(event.get("tier") or "1000")
            return {"kind": "chat", "text": f"{author} 订阅了频道（Tier {tier}）", "author": author}
        return None

    def ingest_irc(self, line: str) -> dict[str, Any]:
        if not isinstance(line, str) or not line.strip():
            raise TwitchEventSubError("IRC line is required")
        raw = line.strip("\r\n")
        if raw.startswith("PING "):
            return {"accepted": True, "kind": "ping", "queued": False, "externalSideEffects": False}
        if " PRIVMSG #" not in raw:
            return {"accepted": True, "kind": "ignored", "queued": False, "externalSideEffects": False}
        prefix, _, trailing = raw.partition(" PRIVMSG #")
        _channel, separator, text = trailing.partition(" :")
        if not separator or not text.strip():
            raise TwitchEventSubError("IRC PRIVMSG text is missing")
        author = prefix.removeprefix(":").split("!", 1)[0] or "twitch"
        if not self._claim_event_slot():
            with self._seen_lock:
                self._throttled_events += 1
            return {
                "accepted": True,
                "kind": "chat",
                "throttled": True,
                "queued": False,
                "externalSideEffects": False,
            }
        queued = self.enqueue_event({"kind": "chat", "text": text.strip(), "author": author, "source": "twitch"})
        with self._seen_lock:
            self._last_event_at = datetime.now(UTC).isoformat()
            self._persist_state_locked()
        return {"accepted": True, "kind": "chat", "queued": True, "event": queued.get("event") if isinstance(queued, dict) else None, "externalSideEffects": False}

    def _claim_event_slot(self, *, now: float | None = None) -> bool:
        current = time.time() if now is None else float(now)
        if not math.isfinite(current):
            return False
        cutoff = current - 60.0
        with self._seen_lock:
            while self._event_times and self._event_times[0] <= cutoff:
                self._event_times.popleft()
            if len(self._event_times) >= self.max_events_per_minute:
                return False
            self._event_times.append(current)
            return True
