from __future__ import annotations

import asyncio

import pytest
from _onebot_test_support import WEBHOOK, TurnService, _client, _event, _registry
from modules.agent.turn_store import TurnCommitStore


@pytest.mark.parametrize("protocol,status,retcode,expected", [
    ("onebot11", "ok", 0, 200),
    ("onebot11", "async", 1, 409),
    ("onebot11", "failed", 100, 502),
    ("onebot11", "ok", 1, 502),
    ("onebot11", "async", 0, 502),
    ("onebot11", "failed", 0, 502),
    ("onebot11", None, None, 502),
    ("onebot11", "ok", "0", 502),
    ("onebot11", "ok", False, 502),
    ("onebot12", "ok", 0, 200),
    ("onebot12", "failed", 10001, 502),
    ("onebot12", "async", 1, 502),
    ("generic", None, None, 200),
])
@pytest.mark.asyncio
async def test_bridge_application_result_overrides_http_200(tmp_path, protocol, status, retcode, expected) -> None:
    registry = _registry(bridgeProtocol=protocol)
    response = {"status_code": 200, "ok": True, "sent": True}
    if status is not None:
        response.update(status=status, retcode=retcode)
    calls = []
    registry._http_post = lambda *args: calls.append(args) or response
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    async with _client(registry, TurnService(), store) as client:
        result = await client.post(WEBHOOK, json=_event())
    assert result.status_code == expected
    assert store.connector_delivery("connector:qq:1")["status"] == {
        200: "delivered", 409: "sending", 502: "failed",
    }[expected]
    assert len(calls) == 1


@pytest.mark.parametrize("failure", ["read", "json", "async"])
@pytest.mark.parametrize("via_retry", [False, True])
@pytest.mark.asyncio
async def test_uncertain_send_is_never_resent(tmp_path, monkeypatch, failure, via_retry) -> None:
    import modules.system.message_connectors as connectors

    calls = []

    class Response:
        status = 200

        def getcode(self):
            return self.status

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            pass

        def read(self, _limit):
            if failure == "read":
                raise OSError("response read lost")
            return b'{"status":"async","retcode":1}' if failure == "async" else b'invalid json'

    def post(*_args, **_kwargs):
        calls.append(1)
        return Response()

    monkeypatch.setattr(connectors, "urlopen", post)
    registry = _registry()
    registry._http_post = connectors._default_http_post
    clock = [1000.0]
    store = TurnCommitStore(tmp_path / "turns.sqlite3", wall_clock=lambda: clock[0])
    service = TurnService()
    async with _client(registry, service, store) as client:
        if via_retry:
            service.error = True
            assert (await client.post(WEBHOOK, json=_event())).status_code == 502
            service.error = False
            result = await client.post("/api/system/connectors/qq/events/1/retry")
        else:
            result = await client.post(WEBHOOK, json=_event())
        assert result.status_code == 409
        assert result.json()["outcome"] == "unknown"
        assert store.connector_delivery("connector:qq:1")["status"] == "sending"
        clock[0] += 2000
        # Expiry and process restart must not authorize another provider send.
        restarted = TurnCommitStore(tmp_path / "turns.sqlite3", wall_clock=lambda: clock[0])
        assert restarted.reset_connector_delivery_for_retry("connector:qq:1") is False
        assert restarted.claim_connector_delivery(
            "connector:qq:1", "connector:qq:1", "qq", "1", "new-process",
        )["status"] != "claimed"
        assert (await client.post(WEBHOOK, json=_event())).status_code == 409
        assert (await client.post("/api/system/connectors/qq/events/1/retry")).status_code == 409
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_cancel_during_qq_retry_send_keeps_unknown_state(tmp_path) -> None:
    import threading

    registry = _registry()
    service = TurnService()
    service.error = True
    clock = [1000.0]
    store = TurnCommitStore(tmp_path / "turns.sqlite3", wall_clock=lambda: clock[0])
    started = threading.Event()
    release = threading.Event()
    finished = threading.Event()
    calls = []

    def post(*args):
        calls.append(args)
        started.set()
        try:
            assert release.wait(5)
            return {"status": "ok", "retcode": 0}
        finally:
            finished.set()

    async with _client(registry, service, store) as client:
        assert (await client.post(WEBHOOK, json=_event())).status_code == 502
        service.error = False
        registry._http_post = post
        running = asyncio.create_task(client.post("/api/system/connectors/qq/events/1/retry"))
        try:
            assert await asyncio.to_thread(started.wait, 3)
            running.cancel()
            with pytest.raises(asyncio.CancelledError):
                await running
            assert store.connector_delivery("connector:qq:1")["status"] == "sending"
            clock[0] += 2000
            assert store.reset_connector_delivery_for_retry("connector:qq:1") is False
            retry = await client.post("/api/system/connectors/qq/events/1/retry")
            assert retry.status_code == 409
            assert retry.json()["outcome"] == "unknown"
        finally:
            release.set()
            await asyncio.to_thread(finished.wait, 3)
            if not running.done():
                running.cancel()
                await asyncio.gather(running, return_exceptions=True)
    assert len(calls) == 1


@pytest.mark.parametrize("via_retry", [False, True])
@pytest.mark.asyncio
async def test_qq_delivery_commit_exception_keeps_send_unknown(tmp_path, monkeypatch, via_retry) -> None:
    registry = _registry()
    calls = []
    registry._http_post = lambda *args: calls.append(args) or {"status": "ok", "retcode": 0}
    service = TurnService()
    store = TurnCommitStore(tmp_path / "turns.sqlite3")

    def unavailable(*_args):
        raise OSError("local commit unavailable after provider success")

    monkeypatch.setattr(store, "mark_connector_delivery_sent", unavailable)
    async with _client(registry, service, store) as client:
        if via_retry:
            service.error = True
            assert (await client.post(WEBHOOK, json=_event())).status_code == 502
            service.error = False
            result = await client.post("/api/system/connectors/qq/events/1/retry")
        else:
            result = await client.post(WEBHOOK, json=_event())
        assert result.status_code == 409
        assert result.json()["outcome"] == "unknown"
        assert store.connector_delivery("connector:qq:1")["status"] == "sending"
        assert (await client.post("/api/system/connectors/qq/events/1/retry")).status_code == 409
    assert len(calls) == 1
