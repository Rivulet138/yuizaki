"""Confirmed stream action execution with bounded provider side effects."""

from __future__ import annotations

import time
from collections.abc import Mapping
from copy import deepcopy
from datetime import UTC, datetime
from typing import Any, cast

from .obs_websocket import ObsWebSocketAdapter
from .stream_runtime_persistence import _EXTERNAL_ACTIONS, _MAX_EVENT_TEXT


class StreamExecutionMixin:
    def execute(self, payload: Mapping[str, Any] | None = None) -> dict[str, Any]:
        body = dict(payload or {})
        request_id = body.get("requestId")
        action_from_request = body.get("action")
        if not isinstance(request_id, str) or not request_id.strip():
            raise ValueError("requestId is required")
        if not isinstance(action_from_request, str) or not action_from_request.strip():
            raise ValueError("action is required")
        if body.get("confirmed") is not True:
            raise ValueError("confirmed must be true")
        params = body.get("params", {})
        if not isinstance(params, Mapping):
            raise TypeError("params must be an object")
        with self._lock:
            ticket = self._previews.get(request_id)
        if ticket is None:
            raise ValueError("preview requestId is unknown or already used")
        if time.time() >= float(ticket["expiresAt"]):
            with self._lock:
                self._previews.pop(request_id, None)
            raise ValueError("preview has expired")
        if ticket["params"] != dict(params):
            raise ValueError("execute params do not match preview")
        if ticket["action"] != action_from_request.strip():
            raise ValueError("execute action does not match preview")
        adapter = self._obs_adapter
        action = str(ticket["action"])
        draft_id = params.get("draftId")
        draft_identity = {"draftId": draft_id} if action == "stream.chat_send" and isinstance(draft_id, str) else {}
        if action == "stream.chat_send":
            if not self._twitch_chat_adapter.configured:
                raise RuntimeError("Twitch chat sender is not configured")
            if self._twitch_ingress.snapshot().get("revoked") is True:
                raise RuntimeError("Twitch EventSub is revoked; reconfigure Twitch before sending")
        elif action == "stream.twitch_subscriptions_sync":
            if not self._twitch_ingress.subscription_provider_configured:
                raise RuntimeError("Twitch subscription provider is not configured")
        elif action not in {"stream.caption_draft"} and (adapter is None or not adapter.configured):
            raise RuntimeError("OBS adapter is not configured")
        if action not in {"stream.caption_draft", "stream.chat_send", "stream.twitch_subscriptions_sync"} and adapter is None:
            raise RuntimeError("OBS adapter is not configured")
        obs_adapter = cast(ObsWebSocketAdapter, adapter)
        scene_name: str | None = None
        profile_name: str | None = None
        if action == "stream.scene_switch":
            scene_name = params.get("sceneName")
            if not isinstance(scene_name, str) or not scene_name.strip() or len(scene_name.strip()) > 200:
                raise ValueError("sceneName is required and must be 200 characters or less")
        if action == "stream.profile_switch":
            profile_name = params.get("profileName")
            if not isinstance(profile_name, str) or not profile_name.strip() or len(profile_name.strip()) > 200:
                raise ValueError("profileName is required and must be 200 characters or less")
        # Claim atomically before invoking the provider. A timeout or provider
        # exception therefore cannot replay the same requestId.
        with self._lock:
            # Re-read the ticket under the claim lock. Two concurrent execute
            # requests must never both reach a provider.
            current_ticket = self._previews.get(request_id)
            if current_ticket is None:
                raise ValueError("preview requestId is unknown or already used")
            if time.time() >= float(current_ticket["expiresAt"]):
                self._previews.pop(request_id, None)
                raise ValueError("preview has expired")
            if current_ticket["params"] != dict(params):
                raise ValueError("execute params do not match preview")
            if current_ticket["action"] != action:
                raise ValueError("execute action does not match preview")
            # Re-check revocation while holding the claim lock.  EventSub can
            # revoke Twitch between the initial capability check and this
            # point; no new chat send may cross the provider boundary after
            # the runtime has observed that safety state.
            if action == "stream.chat_send" and self._twitch_ingress.snapshot().get("revoked") is True:
                raise RuntimeError("Twitch EventSub is revoked; reconfigure Twitch before sending")
            if bool(self._state["policy"].get("humanTakeover")):
                raise RuntimeError("human takeover is active; agent execution is blocked")
            chat_send_at: float | None = None
            if action == "stream.chat_send":
                text = params.get("text")
                if not isinstance(text, str) or not text.strip():
                    raise ValueError("text is required")
                moderation = self._moderation_policy.evaluate(text, self._chat_send_times)
                if not moderation.allowed:
                    raise ValueError(f"{moderation.reason_code}: {moderation.error_message()}")
                chat_send_at = time.time()
            self._previews.pop(request_id, None)
            self._record_action_locked(
                {
                    "action": action,
                    "requestId": request_id,
                    "at": datetime.now(UTC).isoformat(),
                    "status": "sending",
                    "outcome": "sending",
                    **draft_identity,
                    "externalSideEffects": action in _EXTERNAL_ACTIONS,
                },
                require_persistence=action in _EXTERNAL_ACTIONS,
            )
            self._inflight_requests.add(request_id)
            if chat_send_at is not None:
                self._chat_send_times.append(chat_send_at)
        try:
            try:
                if action == "stream.caption_draft":
                    text = params.get("text", "")
                    if not isinstance(text, str) or not text.strip():
                        raise ValueError("text is required")
                    if len(text) > _MAX_EVENT_TEXT:
                        raise ValueError(f"text must be {_MAX_EVENT_TEXT} characters or less")
                    response = {"draft": text.strip()}
                    verification_status = "local_only"
                elif action == "stream.chat_send":
                    text = params.get("text")
                    if not isinstance(text, str) or not text.strip():
                        raise ValueError("text is required")
                    response = self._twitch_chat_adapter.send_message(text)
                    verification_status = "provider_acknowledged" if response.get("sent") is True else "unknown_effect"
                elif action == "stream.twitch_subscriptions_sync":
                    response = self._twitch_ingress.sync_subscription_plan()
                    verification_status = "provider_acknowledged" if response.get("subscriptionPlan", {}).get("status") == "synced" else "unknown_effect"
                elif action == "stream.status":
                    response = obs_adapter.get_stream_status()
                    verification_status = "provider_acknowledged"
                elif action == "stream.scene_preview":
                    response = obs_adapter.get_scene_list()
                    verification_status = "provider_acknowledged"
                elif action == "stream.scene_switch":
                    assert scene_name is not None
                    response = obs_adapter.set_current_program_scene(scene_name.strip())
                    verification = obs_adapter.get_current_program_scene()
                    verification_status = "provider_acknowledged" if verification.get("currentProgramSceneName") == scene_name.strip() else "unknown_effect"
                elif action == "stream.profile_preview":
                    response = obs_adapter.get_profile_list()
                    verification_status = "provider_acknowledged"
                elif action == "stream.profile_switch":
                    assert profile_name is not None
                    response = obs_adapter.set_current_profile(profile_name.strip())
                    verification = obs_adapter.get_current_profile()
                    verification_status = "provider_acknowledged" if verification.get("currentProfileName") == profile_name.strip() else "unknown_effect"
                elif action == "stream.broadcast_start":
                    response = obs_adapter.start_stream()
                    verification = obs_adapter.get_stream_status()
                    verification_status = "provider_acknowledged" if verification.get("outputActive") is True else "unknown_effect"
                elif action == "stream.broadcast_stop":
                    response = obs_adapter.stop_stream()
                    verification = obs_adapter.get_stream_status()
                    verification_status = "provider_acknowledged" if verification.get("outputActive") is False else "unknown_effect"
                else:
                    raise ValueError(f"action cannot be executed: {action}")
            except Exception as exc:
                now = datetime.now(UTC).isoformat()
                audit = {
                    "action": action,
                    **draft_identity,
                    "requestId": request_id,
                    "at": now,
                    "status": "unknown_effect",
                    "confirmed": True,
                    "outcome": "unknown_effect",
                    "externalSideEffects": action in _EXTERNAL_ACTIONS,
                    "errorCode": type(exc).__name__,
                }
                with self._lock:
                    self._state["state"] = "error"
                    self._record_action_locked(audit)
                raise RuntimeError(f"unknown_effect: {type(exc).__name__}") from exc
            if verification_status == "unknown_effect":
                now = datetime.now(UTC).isoformat()
                audit = {
                    "action": action,
                    **draft_identity,
                    "requestId": request_id,
                    "at": now,
                    "status": "unknown_effect",
                    "confirmed": True,
                    "outcome": "unknown_effect",
                    "externalSideEffects": action in _EXTERNAL_ACTIONS,
                    "errorCode": "verification_mismatch",
                }
                with self._lock:
                    self._state["state"] = "error"
                    self._record_action_locked(audit)
                raise RuntimeError("unknown_effect: provider verification did not confirm the requested state")
            now = datetime.now(UTC).isoformat()
            audit = {
                "action": action,
                **draft_identity,
                "requestId": request_id,
                "at": now,
                "status": "known_success",
                "confirmed": True,
                "outcome": "known_success",
                "externalSideEffects": action in _EXTERNAL_ACTIONS,
                "verificationStatus": verification_status,
            }
            with self._lock:
                if action == "stream.broadcast_start":
                    self._state["state"] = "live"
                elif action == "stream.broadcast_stop":
                    self._state["state"] = "ended"
                elif action in {"stream.status", "stream.scene_preview", "stream.scene_switch"}:
                    self._state["state"] = "live" if response.get("outputActive") is True else "ready"
                self._record_action_locked(audit)
            snapshot = self.snapshot()
            return {
                "schemaVersion": self.SCHEMA_VERSION,
                "ok": True,
                "executed": True,
                "requestId": request_id,
                "action": action,
                "result": response,
                "outcome": "known_success",
                "verificationStatus": verification_status,
                "audit": deepcopy(audit),
                "auditEvent": deepcopy(audit),
                "externalSideEffects": action in _EXTERNAL_ACTIONS,
                "state": snapshot,
            }
        finally:
            with self._lock:
                self._inflight_requests.discard(request_id)
