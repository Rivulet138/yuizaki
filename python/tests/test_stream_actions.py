from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from modules.system.stream_runtime import StreamRuntime
from routes.system_api import create_system_router


def test_chat_send_requires_preview_confirmation_and_uses_twitch_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, object]] = []

    class Response:
        status_code = 200
        content = b'{"data":[{"is_sent":true,"message_id":"msg-1"}]}'

        @staticmethod
        def json() -> dict[str, object]:
            return {"data": [{"is_sent": True, "message_id": "msg-1"}]}

    class Httpx:
        @staticmethod
        def post(url: str, **kwargs: object) -> Response:
            calls.append({"url": url, **kwargs})
            return Response()

    monkeypatch.setitem(sys.modules, "httpx", Httpx)
    stream = StreamRuntime(
        twitch_client_id="client",
        twitch_chat_token="token",
        twitch_broadcaster_id="broadcaster",
        twitch_sender_id="sender",
    )
    preview = stream.preview({"action": "stream.chat_send", "params": {"text": "hello"}})
    request_id = preview["preview"]["requestId"]
    assert preview["executed"] is False
    assert calls == []
    with pytest.raises(RuntimeError, match="human takeover"):
        stream.execute({"requestId": request_id, "action": "stream.chat_send", "params": {"text": "hello"}, "confirmed": True})
    assert calls == []

    stream.set_takeover(False)
    preview = stream.preview({"action": "stream.chat_send", "params": {"text": "hello"}})
    result = stream.execute({"requestId": preview["preview"]["requestId"], "action": "stream.chat_send", "params": {"text": "hello"}, "confirmed": True})
    assert result["ok"] is True
    assert result["externalSideEffects"] is True
    assert result["verificationStatus"] == "provider_acknowledged"
    assert calls[0]["url"] == "https://api.twitch.tv/helix/chat/messages"


def test_stream_action_history_persists_sending_and_known_success_before_restart(tmp_path: Path) -> None:
    actions_path = tmp_path / "stream_actions.json"

    class FakeObs:
        configured = True

        def start_stream(self) -> dict[str, object]:
            payload = json.loads(actions_path.read_text(encoding="utf-8"))
            assert payload["actions"][-1]["status"] == "sending"
            return {}

        def get_stream_status(self) -> dict[str, object]:
            return {"outputActive": True}

    stream = StreamRuntime(obs_adapter=FakeObs(), actions_path=actions_path)
    preview = stream.preview({"action": "stream.broadcast_start", "params": {}})
    stream.set_takeover(False)
    result = stream.execute({
        "requestId": preview["preview"]["requestId"],
        "action": "stream.broadcast_start",
        "params": {},
        "confirmed": True,
    })

    assert result["outcome"] == "known_success"
    history = stream.actions(10)["actions"]
    assert [item["status"] for item in history] == ["known_success", "sending"]
    assert all("params" not in item and "result" not in item for item in history)

    restarted = StreamRuntime(actions_path=actions_path)
    assert restarted.snapshot()["lastAction"]["status"] == "known_success"
    assert restarted.actions(10)["actions"] == history


def test_stream_action_provider_error_persists_unknown_effect_without_retry(tmp_path: Path) -> None:
    actions_path = tmp_path / "stream_actions.json"

    class FailingObs:
        configured = True

        def start_stream(self) -> dict[str, object]:
            raise TimeoutError("POST https://example.test/send?access_token=secret-token failed: Bearer hidden")

    stream = StreamRuntime(obs_adapter=FailingObs(), actions_path=actions_path)
    preview = stream.preview({"action": "stream.broadcast_start", "params": {}})
    stream.set_takeover(False)
    with pytest.raises(RuntimeError, match="unknown_effect"):
        stream.execute({
            "requestId": preview["preview"]["requestId"],
            "action": "stream.broadcast_start",
            "params": {},
            "confirmed": True,
        })

    statuses = [item["status"] for item in stream.actions(10)["actions"]]
    assert statuses == ["unknown_effect", "sending"]
    restarted = StreamRuntime(actions_path=actions_path)
    assert [item["status"] for item in restarted.actions(10)["actions"]] == statuses
    assert restarted.actions(1)["actions"][0]["errorCode"] == "TimeoutError"


def test_stream_actions_route_is_exposed() -> None:
    router = create_system_router(
        health_handler=dict,
        readiness_handler=dict,
        system_status_handler=dict,
        stream_actions_handler=lambda _limit: {"actions": []},
    )
    assert "/api/system/stream/actions" in {route.path for route in router.routes}
