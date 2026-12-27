from __future__ import annotations

import hashlib
import hmac
import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from modules.system.stream_platforms import (
    InMemoryTwitchSubscriptionProvider,
    TwitchHelixSubscriptionProvider,
)
from modules.system.stream_runtime import StreamRuntime
from routes.system_api import create_system_router


def test_twitch_revocation_state_survives_restart_until_explicit_reset(tmp_path: Path) -> None:
    events_path = tmp_path / "stream_events.json"
    secret = "test-secret"
    stream = StreamRuntime(events_path=events_path, twitch_eventsub_secret=secret)
    body = json.dumps({"subscription": {"type": "channel.chat.message"}, "event": {"message": {"text": "hello"}}}).encode()
    message_id = "revocation-1"
    timestamp = datetime.now(UTC).isoformat()
    signature = "sha256=" + hmac.new(secret.encode(), message_id.encode() + timestamp.encode() + body, hashlib.sha256).hexdigest()
    headers = {
        "Twitch-Eventsub-Message-Id": message_id,
        "Twitch-Eventsub-Message-Timestamp": timestamp,
        "Twitch-Eventsub-Message-Signature": signature,
        "Twitch-Eventsub-Message-Type": "revocation",
    }
    stream.ingest_twitch_eventsub(body, headers)
    assert stream.snapshot()["platforms"]["twitch"]["revoked"] is True

    restarted = StreamRuntime(events_path=events_path, twitch_eventsub_secret=secret)
    twitch = restarted.snapshot()["platforms"]["twitch"]
    assert twitch["revoked"] is True
    assert twitch["connectionStatus"] == "revoked"
    reset = restarted.reconfigure_twitch()
    assert reset["externalSideEffects"] is False
    assert restarted.snapshot()["platforms"]["twitch"]["revoked"] is False


def test_twitch_eventsub_subscription_plan_is_local_and_persistent(tmp_path: Path) -> None:
    events_path = tmp_path / "stream_events.json"
    stream = StreamRuntime(events_path=events_path, twitch_eventsub_secret="test-secret")

    result = stream.configure_twitch_subscriptions({
        "subscriptions": ["channel.chat.message", "channel.follow", "channel.chat.message"],
    })
    plan = result["subscriptionPlan"]
    assert result["ok"] is True
    assert result["externalSideEffects"] is False
    assert plan["status"] == "planned"
    assert plan["management"] == "local_only"
    assert plan["remoteSyncAvailable"] is False
    assert plan["desired"] == ["channel.chat.message", "channel.follow"]
    assert plan["active"] == []

    restarted = StreamRuntime(events_path=events_path, twitch_eventsub_secret="test-secret")
    restarted_plan = restarted.snapshot()["platforms"]["twitch"]["subscriptionPlan"]
    assert restarted_plan["desired"] == ["channel.chat.message", "channel.follow"]
    assert restarted_plan["active"] == []
    assert restarted_plan["management"] == "local_only"


def test_twitch_eventsub_subscription_plan_rejects_unknown_types_without_mutation(tmp_path: Path) -> None:
    stream = StreamRuntime(events_path=tmp_path / "stream_events.json", twitch_eventsub_secret="test-secret")
    with pytest.raises(ValueError, match="unsupported EventSub subscription type"):
        stream.configure_twitch_subscriptions({"subscriptions": ["channel.unknown"]})
    assert stream.snapshot()["platforms"]["twitch"]["subscriptionPlan"]["desired"] == []


def test_twitch_staging_provider_is_idempotent_and_reconciles_with_preview(tmp_path: Path) -> None:
    provider = InMemoryTwitchSubscriptionProvider(["channel.follow"])
    stream = StreamRuntime(
        events_path=tmp_path / "stream_events.json",
        twitch_eventsub_secret="test-secret",
        twitch_subscription_provider=provider,
    )
    assert provider.create_subscription("channel.follow")["id"] == "staging-sub-1"
    stream.configure_twitch_subscriptions({"subscriptions": ["channel.chat.message", "channel.follow"]})
    stream.set_takeover(False)
    preview = stream.preview({"action": "stream.twitch_subscriptions_sync"})
    sync = preview["preview"]["subscriptionSync"]
    assert sync["provider"] == "in-memory-staging"
    assert sync["active"][0]["type"] == "channel.follow"
    assert sync["toCreate"] == ["channel.chat.message"]
    request_id = preview["preview"]["requestId"]
    result = stream.execute({"requestId": request_id, "action": "stream.twitch_subscriptions_sync", "params": {}, "confirmed": True})
    assert result["outcome"] == "known_success"
    assert result["result"]["subscriptionPlan"]["status"] == "synced"
    assert stream.snapshot()["platforms"]["twitch"]["subscriptionPlan"]["active"] == ["channel.follow", "channel.chat.message"]
    with pytest.raises(ValueError, match="unknown or already used"):
        stream.execute({"requestId": request_id, "action": "stream.twitch_subscriptions_sync", "params": {}, "confirmed": True})


def test_twitch_helix_provider_uses_explicit_http_boundary_without_leaking_secret() -> None:
    calls: list[dict[str, object]] = []

    class Response:
        def __init__(self, status_code: int, payload: object) -> None:
            self.status_code = status_code
            self._payload = payload
            self.content = b"{}"

        def json(self) -> object:
            return self._payload

    responses = [
        Response(200, {"data": [{"id": "sub-1", "type": "channel.follow", "status": "enabled"}]}),
        Response(202, {"data": [{"id": "sub-2", "type": "channel.chat.message", "status": "enabled"}]}),
        Response(204, {}),
    ]

    def request(method: str, url: str, **kwargs: object) -> Response:
        calls.append({"method": method, "url": url, **kwargs})
        return responses.pop(0)

    provider = TwitchHelixSubscriptionProvider(
        client_id="client-id",
        access_token="Bearer secret-token",
        broadcaster_id="broadcaster-1",
        callback_url="https://example.test/twitch/eventsub",
        secret="eventsub-secret-value",
        request=request,
    )
    assert provider.configured is True
    assert provider.list_subscriptions()[0]["type"] == "channel.follow"
    created = provider.create_subscription("channel.chat.message")
    assert created["id"] == "sub-2"
    deleted = provider.delete_subscription("sub-2")
    assert deleted == {"id": "sub-2", "type": "channel.chat.message", "status": "removed"}
    assert [call["method"] for call in calls] == ["GET", "POST", "DELETE"]
    post_body = calls[1]["json"]
    assert isinstance(post_body, dict)
    assert post_body["transport"]["callback"] == "https://example.test/twitch/eventsub"
    assert "secret-token" not in repr(created)
    assert "eventsub-secret-value" not in repr(deleted)


def test_twitch_helix_provider_is_fail_closed_when_callback_or_secret_is_weak() -> None:
    provider = TwitchHelixSubscriptionProvider(
        client_id="client-id",
        access_token="token",
        broadcaster_id="broadcaster-1",
        callback_url="http://localhost/eventsub",
        secret="short",
        request=lambda *_args, **_kwargs: None,
    )
    assert provider.configured is False
    with pytest.raises(ValueError, match="provider is not configured"):
        provider.list_subscriptions()


def test_twitch_subscription_sync_without_provider_is_not_executable(tmp_path: Path) -> None:
    stream = StreamRuntime(events_path=tmp_path / "stream_events.json", twitch_eventsub_secret="test-secret")
    stream.configure_twitch_subscriptions({"subscriptions": ["channel.follow"]})
    stream.set_takeover(False)
    capability = next(item for item in stream.snapshot()["capabilities"] if item["id"] == "stream.twitch_subscriptions_sync")
    assert capability["available"] is False
    with pytest.raises(RuntimeError, match="provider is not configured"):
        stream.preview({"action": "stream.twitch_subscriptions_sync"})


def test_twitch_subscription_provider_failure_records_unknown_effect(tmp_path: Path) -> None:
    class FailingProvider(InMemoryTwitchSubscriptionProvider):
        def create_subscription(self, subscription_type: str):
            raise RuntimeError("staging failure")

    provider = FailingProvider()
    stream = StreamRuntime(
        events_path=tmp_path / "stream_events.json",
        twitch_eventsub_secret="test-secret",
        twitch_subscription_provider=provider,
    )
    stream.configure_twitch_subscriptions({"subscriptions": ["channel.follow"]})
    stream.set_takeover(False)
    preview = stream.preview({"action": "stream.twitch_subscriptions_sync"})
    with pytest.raises(RuntimeError, match="unknown_effect"):
        stream.execute({"requestId": preview["preview"]["requestId"], "action": "stream.twitch_subscriptions_sync", "params": {}, "confirmed": True})
    assert stream.actions()["actions"][0]["status"] == "unknown_effect"


def test_twitch_eventsub_subscription_route_is_exposed() -> None:
    router = create_system_router(
        health_handler=dict,
        readiness_handler=dict,
        system_status_handler=dict,
        stream_twitch_subscriptions_handler=lambda _payload: {"ok": True},
    )
    assert "/api/system/stream/twitch/subscriptions" in {route.path for route in router.routes}
