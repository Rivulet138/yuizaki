"""Twitch provider clients for subscription management and chat sending."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any, Protocol

TWITCH_CHAT_ENDPOINT = "https://api.twitch.tv/helix/chat/messages"
_EVENTSUB_SUBSCRIPTION_TYPES = (
    "channel.chat.message",
    "channel.follow",
    "channel.subscribe",
)
_EVENTSUB_SUBSCRIPTION_SET = frozenset(_EVENTSUB_SUBSCRIPTION_TYPES)


class TwitchSubscriptionProvider(Protocol):
    """Explicit provider boundary for EventSub subscription reconciliation."""

    @property
    def name(self) -> str: ...

    def list_subscriptions(self) -> list[Mapping[str, Any]]: ...

    def create_subscription(self, subscription_type: str) -> Mapping[str, Any]: ...

    def delete_subscription(self, subscription_id: str) -> Mapping[str, Any]: ...


class InMemoryTwitchSubscriptionProvider:
    """Deterministic staging provider; it never opens a network connection."""

    name = "in-memory-staging"

    def __init__(self, subscription_types: list[str] | None = None) -> None:
        self._subscriptions: dict[str, str] = {}
        for subscription_type in subscription_types or []:
            if subscription_type in _EVENTSUB_SUBSCRIPTION_SET:
                self.create_subscription(subscription_type)

    def list_subscriptions(self) -> list[Mapping[str, Any]]:
        return [
            {"id": subscription_id, "type": subscription_type}
            for subscription_id, subscription_type in self._subscriptions.items()
        ]

    def create_subscription(self, subscription_type: str) -> Mapping[str, Any]:
        if subscription_type not in _EVENTSUB_SUBSCRIPTION_SET:
            raise TwitchEventSubError("unsupported EventSub subscription type")
        for subscription_id, current_type in self._subscriptions.items():
            if current_type == subscription_type:
                return {"id": subscription_id, "type": current_type, "status": "enabled"}
        subscription_id = f"staging-sub-{len(self._subscriptions) + 1}"
        self._subscriptions[subscription_id] = subscription_type
        return {"id": subscription_id, "type": subscription_type, "status": "enabled"}

    def delete_subscription(self, subscription_id: str) -> Mapping[str, Any]:
        subscription_type = self._subscriptions.pop(subscription_id, None)
        if subscription_type is None:
            raise TwitchEventSubError("subscription id is unknown")
        return {"id": subscription_id, "type": subscription_type, "status": "removed"}


class TwitchHelixSubscriptionProvider:
    """Explicit Twitch Helix EventSub subscription manager.

    The provider is inert until the application explicitly selects it and
    supplies all required configuration. It performs one short-lived HTTP
    request per operation and never retries or exposes the access token.
    """

    name = "twitch-helix"
    endpoint = "https://api.twitch.tv/helix/eventsub/subscriptions"

    def __init__(
        self,
        *,
        client_id: str | None,
        access_token: str | None,
        broadcaster_id: str | None,
        callback_url: str | None,
        secret: str | None,
        moderator_id: str | None = None,
        timeout: float = 5.0,
        request: Callable[..., Any] | None = None,
    ) -> None:
        self.client_id = str(client_id or "").strip()
        self.access_token = str(access_token or "").strip().removeprefix("Bearer ").removeprefix("oauth:").strip()
        self.broadcaster_id = str(broadcaster_id or "").strip()
        self.callback_url = str(callback_url or "").strip()
        self.secret = str(secret or "").strip()
        self.moderator_id = str(moderator_id or self.broadcaster_id).strip()
        self.timeout = max(0.5, min(float(timeout), 15.0))
        self._request = request
        self._known_types: dict[str, str] = {}

    @property
    def configured(self) -> bool:
        return bool(
            self.client_id
            and self.access_token
            and self.broadcaster_id
            and self.callback_url.startswith("https://")
            and len(self.secret) >= 10
            and self.moderator_id
        )

    def _call(self, method: str, **kwargs: Any) -> Any:
        if not self.configured:
            raise TwitchEventSubError("Twitch Helix subscription provider is not configured")
        headers = {
            "Client-Id": self.client_id,
            "Authorization": f"Bearer {self.access_token}",
            "Content-Type": "application/json",
        }
        try:
            if self._request is not None:
                response = self._request(method, self.endpoint, headers=headers, timeout=self.timeout, **kwargs)
            else:
                import httpx

                response = httpx.request(method, self.endpoint, headers=headers, timeout=self.timeout, **kwargs)
        except TwitchEventSubError:
            raise
        except Exception as exc:
            raise RuntimeError(f"Twitch Helix request failed: {type(exc).__name__}") from exc
        status_code = int(getattr(response, "status_code", 0) or 0)
        try:
            payload = response.json() if getattr(response, "content", b"") else {}
        except Exception as exc:
            raise RuntimeError("Twitch Helix returned invalid JSON") from exc
        if status_code < 200 or status_code >= 300:
            message = payload.get("message") if isinstance(payload, Mapping) else None
            raise RuntimeError(f"Twitch Helix request rejected ({status_code}): {str(message or 'provider_error')[:120]}")
        return payload

    @staticmethod
    def _records(payload: Any) -> list[dict[str, Any]]:
        data = payload.get("data") if isinstance(payload, Mapping) else None
        if not isinstance(data, list):
            raise TypeError("Twitch Helix subscription response is missing data")
        records: list[dict[str, Any]] = []
        for item in data:
            if not isinstance(item, Mapping):
                raise TypeError("Twitch Helix subscription metadata is invalid")
            subscription_id = item.get("id")
            subscription_type = item.get("type")
            status = item.get("status")
            if not isinstance(subscription_id, str) or not isinstance(subscription_type, str):
                raise TypeError("Twitch Helix subscription metadata is incomplete")
            records.append({"id": subscription_id, "type": subscription_type, "status": str(status or "")[:40]})
        return records

    def list_subscriptions(self) -> list[Mapping[str, Any]]:
        records = self._records(self._call("GET"))
        self._known_types = {str(item["id"]): str(item["type"]) for item in records}
        return [dict(record) for record in records]

    def create_subscription(self, subscription_type: str) -> Mapping[str, Any]:
        if subscription_type not in _EVENTSUB_SUBSCRIPTION_SET:
            raise TwitchEventSubError("unsupported EventSub subscription type")
        conditions: dict[str, str] = {"broadcaster_user_id": self.broadcaster_id}
        if subscription_type == "channel.follow":
            conditions["moderator_user_id"] = self.moderator_id
        elif subscription_type == "channel.chat.message":
            conditions["user_id"] = self.moderator_id
        payload = self._call(
            "POST",
            json={
                "type": subscription_type,
                "version": "1",
                "condition": conditions,
                "transport": {"method": "webhook", "callback": self.callback_url, "secret": self.secret},
            },
        )
        records = self._records(payload)
        if len(records) != 1 or records[0]["type"] != subscription_type:
            raise RuntimeError("Twitch Helix create response is invalid")
        self._known_types[records[0]["id"]] = records[0]["type"]
        return records[0]

    def delete_subscription(self, subscription_id: str) -> Mapping[str, Any]:
        value = str(subscription_id or "").strip()
        if not value or len(value) > 160:
            raise TwitchEventSubError("subscription id is invalid")
        subscription_type = self._known_types.get(value)
        if subscription_type is None:
            raise TwitchEventSubError("subscription id is not known; refresh subscriptions first")
        self._call("DELETE", params={"id": value})
        self._known_types.pop(value, None)
        return {"id": value, "type": subscription_type, "status": "removed"}


class TwitchEventSubError(ValueError):
    """A malformed or unauthenticated Twitch webhook request."""


class TwitchChatAdapter:
    """Explicit Twitch Helix chat sender.

    The adapter is intentionally short-lived and never retries a request. The
    caller's preview ticket provides the replay boundary; a timeout is treated
    as an unknown provider effect by the stream runtime.
    """

    def __init__(
        self,
        client_id: str | None,
        access_token: str | None,
        broadcaster_id: str | None,
        sender_id: str | None,
        *,
        timeout: float = 5.0,
    ) -> None:
        self.client_id = (client_id or "").strip()
        self.access_token = (access_token or "").strip().removeprefix("Bearer ").strip()
        self.broadcaster_id = (broadcaster_id or "").strip()
        self.sender_id = (sender_id or "").strip()
        self.timeout = max(0.5, min(float(timeout), 15.0))

    def configure(
        self,
        client_id: str | None,
        access_token: str | None,
        broadcaster_id: str | None,
        sender_id: str | None,
    ) -> None:
        """Replace credentials in memory; callers must stop active sends first."""
        self.client_id = str(client_id or "").strip()
        self.access_token = str(access_token or "").strip().removeprefix("Bearer ").strip()
        self.broadcaster_id = str(broadcaster_id or "").strip()
        self.sender_id = str(sender_id or "").strip()

    @property
    def configured(self) -> bool:
        return all((self.client_id, self.access_token, self.broadcaster_id, self.sender_id))

    def send_message(self, text: str) -> dict[str, Any]:
        message = str(text or "").strip()
        if not message:
            raise TwitchEventSubError("Twitch chat message is empty")
        if len(message) > 500:
            raise TwitchEventSubError("Twitch chat message is longer than 500 characters")
        if not self.configured:
            raise TwitchEventSubError("Twitch chat sender is not configured")
        try:
            import httpx

            response = httpx.post(
                TWITCH_CHAT_ENDPOINT,
                headers={
                    "Client-Id": self.client_id,
                    "Authorization": f"Bearer {self.access_token}",
                    "Content-Type": "application/json",
                },
                json={
                    "broadcaster_id": self.broadcaster_id,
                    "sender_id": self.sender_id,
                    "message": message,
                },
                timeout=self.timeout,
            )
            status_code = int(response.status_code)
            payload = response.json() if response.content else {}
        except TwitchEventSubError:
            raise
        except Exception as exc:
            raise RuntimeError(f"Twitch chat request failed: {type(exc).__name__}") from exc
        data = payload.get("data") if isinstance(payload, Mapping) else None
        item = data[0] if isinstance(data, list) and data and isinstance(data[0], Mapping) else {}
        sent = item.get("is_sent") is True
        if status_code < 200 or status_code >= 300 or not sent:
            reason = str(item.get("drop_reason") or payload.get("message") if isinstance(payload, Mapping) else "provider_rejected")
            raise RuntimeError(f"Twitch chat provider rejected message: {reason[:160]}")
        return {
            "provider": "twitch-helix",
            "statusCode": status_code,
            "sent": True,
            "messageId": str(item.get("message_id") or "")[:160] or None,
        }


