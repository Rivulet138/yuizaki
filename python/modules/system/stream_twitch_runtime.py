
"""Twitch connection lifecycle methods for the stream runtime."""

from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from typing import Any

from .stream_platforms import (
    InMemoryTwitchSubscriptionProvider,
    TwitchHelixSubscriptionProvider,
    TwitchSubscriptionProvider,
)


class StreamTwitchMixin:
    def ingest_twitch_eventsub(self, raw_body: bytes, headers: Mapping[str, Any]) -> dict[str, Any]:
        """Verify and queue a Twitch EventSub notification; ingress only."""
        result = self._twitch_ingress.ingest_eventsub(raw_body, headers)
        # A revocation is an immediate safety boundary.  Do not wait for a
        # later status snapshot to stop an IRC reconnect loop or leave the
        # connection intent enabled after Twitch has revoked EventSub.
        if isinstance(result, Mapping) and result.get("revoked") is True:
            self._twitch_connection.mark_revoked()
        return result
    def ingest_twitch_irc(self, line: str) -> dict[str, Any]:
        """Parse a received IRC line; this method never writes to Twitch."""
        return self._twitch_ingress.ingest_irc(line)
    @staticmethod
    def _twitch_config_value(
        payload: Mapping[str, Any],
        values: Mapping[str, str],
        field: str,
        *,
        max_length: int = 512,
    ) -> str:
        clear_key = f"clear{field[0].upper()}{field[1:]}"
        if clear_key in payload and not isinstance(payload[clear_key], bool):
            raise TypeError(f"{clear_key} must be a boolean")
        if payload.get(clear_key) is True:
            return ""
        if field not in payload:
            return str(values.get(field) or "")
        value = payload[field]
        if not isinstance(value, str):
            raise TypeError(f"{field} must be a string")
        clean = value.strip()
        if len(clean) > max_length:
            raise ValueError(f"{field} is too long")
        return clean
    def reconfigure_twitch(self, payload: Mapping[str, Any] | None = None) -> dict[str, Any]:
        """Apply explicit Twitch credentials in memory and clear revocation state.

        The no-payload form remains a compatibility endpoint that only clears a
        persisted revocation marker. Credential values are never returned.
        """
        if payload is None:
            result = self._twitch_ingress.reset_revocation()
            self._twitch_connection.mark_revoked(False)
            with self._lock:
                twitch = self._state.get("platforms", {}).get("twitch")
                if isinstance(twitch, dict):
                    twitch.update(result)
            return {
                "schemaVersion": self.SCHEMA_VERSION,
                "ok": True,
                "twitch": result,
                "externalSideEffects": False,
            }
        if not isinstance(payload, Mapping):
            raise TypeError("Twitch configuration must be an object")
        allowed = {
            "clientId", "eventsubSecret", "eventsubToken", "chatToken",
            "broadcasterId", "senderId", "moderatorId", "channel", "username",
            "eventsubCallbackUrl", "subscriptionProvider",
            "clearClientId", "clearEventsubSecret", "clearEventsubToken", "clearChatToken",
            "clearBroadcasterId", "clearSenderId", "clearModeratorId", "clearChannel",
            "clearUsername", "clearEventsubCallbackUrl", "clearSubscriptionProvider",
        }
        unknown = sorted(str(key) for key in payload if str(key) not in allowed)
        if unknown:
            raise ValueError(f"unsupported Twitch configuration field: {unknown[0]}")
        current = {
            "clientId": self._twitch_chat_adapter.client_id,
            "eventsubSecret": self._twitch_ingress.secret,
            "eventsubToken": self._twitch_eventsub_token,
            "chatToken": self._twitch_chat_adapter.access_token,
            "broadcasterId": self._twitch_chat_adapter.broadcaster_id,
            "senderId": self._twitch_chat_adapter.sender_id,
            "moderatorId": self._twitch_moderator_id,
            "channel": self._twitch_transport.channel,
            "username": self._twitch_transport.username,
            "eventsubCallbackUrl": self._twitch_eventsub_callback_url,
            "subscriptionProvider": str(getattr(getattr(self._twitch_ingress, "_subscription_provider", None), "name", "") or ""),
        }
        next_values = {
            field: self._twitch_config_value(payload, current, field)
            for field in current
        }
        provider_mode = next_values["subscriptionProvider"].lower()
        if provider_mode not in {"", "none", "in-memory-staging", "helix", "twitch-helix"}:
            raise ValueError("subscriptionProvider is unsupported")
        callback_url = next_values["eventsubCallbackUrl"]
        if callback_url and not callback_url.startswith("https://"):
            raise ValueError("eventsubCallbackUrl must use https")

        next_provider: TwitchSubscriptionProvider | None = None
        provider_requested = "subscriptionProvider" in payload or "clearSubscriptionProvider" in payload
        if provider_requested:
            if provider_mode in {"", "none"}:
                next_provider = None
            elif provider_mode == "in-memory-staging":
                next_provider = InMemoryTwitchSubscriptionProvider()
            else:
                candidate = TwitchHelixSubscriptionProvider(
                    client_id=next_values["clientId"],
                    access_token=next_values["eventsubToken"] or next_values["chatToken"],
                    broadcaster_id=next_values["broadcasterId"],
                    callback_url=callback_url,
                    secret=next_values["eventsubSecret"],
                    moderator_id=next_values["moderatorId"] or next_values["broadcasterId"],
                )
                if not candidate.configured:
                    raise ValueError("Twitch Helix subscription configuration is incomplete")
                next_provider = candidate

        # Stop an explicit IRC connection before replacing its credentials.
        self._twitch_connection.stop()
        self._twitch_ingress.configure_secret(next_values["eventsubSecret"])
        self._twitch_chat_adapter.configure(
            next_values["clientId"],
            next_values["chatToken"] or next_values["eventsubToken"],
            next_values["broadcasterId"],
            next_values["senderId"],
        )
        self._twitch_transport.configure(
            access_token=next_values["chatToken"] or next_values["eventsubToken"],
            channel=next_values["channel"],
            username=next_values["username"],
        )
        self._twitch_moderator_id = next_values["moderatorId"]
        self._twitch_eventsub_callback_url = callback_url
        self._twitch_eventsub_token = next_values["eventsubToken"].removeprefix("Bearer ").removeprefix("oauth:").strip()
        if provider_requested:
            self._twitch_ingress.configure_subscription_provider(next_provider)
        self._twitch_connection.configure(self._twitch_transport.configured)
        self._twitch_connection.mark_revoked(False)
        reset = self._twitch_ingress.reset_revocation()
        snapshot = self.snapshot()
        return {
            "schemaVersion": self.SCHEMA_VERSION,
            "ok": True,
            "twitch": snapshot.get("platforms", {}).get("twitch", {}),
            "configured": {
                "eventsub": bool(next_values["eventsubSecret"]),
                "chat": self._twitch_chat_adapter.configured,
                "irc": self._twitch_transport.configured,
                "subscriptions": self._twitch_ingress.subscription_provider_configured,
            },
            "revocation": reset,
            "externalSideEffects": False,
        }
    def probe_twitch(self) -> dict[str, Any]:
        """Return a local readiness snapshot without opening provider connections."""
        snapshot = self.snapshot()
        twitch = snapshot.get("platforms", {}).get("twitch", {})
        if not isinstance(twitch, Mapping):
            twitch = {}
        return {
            "schemaVersion": self.SCHEMA_VERSION,
            "ok": True,
            "configured": {
                "eventsub": twitch.get("eventsubConfigured") is True,
                "chat": twitch.get("chatConfigured") is True,
                "irc": bool((twitch.get("ircConnection") or {}).get("configured")) if isinstance(twitch.get("ircConnection"), Mapping) else False,
                "subscriptions": bool((twitch.get("subscriptionPlan") or {}).get("remoteSyncAvailable")) if isinstance(twitch.get("subscriptionPlan"), Mapping) else False,
            },
            "revoked": twitch.get("revoked") is True,
            "externalSideEffects": False,
        }
    def configure_twitch_subscriptions(self, payload: Mapping[str, Any] | None = None) -> dict[str, Any]:
        """Save a local EventSub plan; remote subscription APIs are not called."""
        body = dict(payload or {})
        subscriptions = body.get("subscriptions")
        result = self._twitch_ingress.configure_subscriptions(subscriptions)
        with self._lock:
            twitch = self._state.get("platforms", {}).get("twitch")
            if isinstance(twitch, dict):
                twitch["subscriptionPlan"] = deepcopy(result.get("subscriptionPlan"))
        return {
            "schemaVersion": self.SCHEMA_VERSION,
            "ok": True,
            "subscriptionPlan": result.get("subscriptionPlan"),
            "externalSideEffects": False,
        }
    def connect_twitch(self) -> dict[str, Any]:
        """Request an explicit Twitch IRC connection attempt."""
        result = self._twitch_connection.start()
        return {"schemaVersion": self.SCHEMA_VERSION, "ok": result["status"] in {"connecting", "connected"}, "ircConnection": result, "externalSideEffects": False}
    def disconnect_twitch(self) -> dict[str, Any]:
        """Stop Twitch IRC reconnect intent without changing EventSub state."""
        result = self._twitch_connection.stop()
        return {"schemaVersion": self.SCHEMA_VERSION, "ok": True, "ircConnection": result, "externalSideEffects": False}
    def tick_twitch(self) -> dict[str, Any]:
        """Advance a pending retry window; transport workers may call this."""
        result = self._twitch_connection.tick()
        return {"schemaVersion": self.SCHEMA_VERSION, "ok": True, "ircConnection": result, "externalSideEffects": False}
