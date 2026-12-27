from __future__ import annotations

import asyncio

import pytest
from _onebot_test_support import WEBHOOK, TurnService, _client, _event, _registry
from modules.agent.turn_store import TurnCommitStore


async def _delivered(store, event_id: int) -> dict:
    for _ in range(100):
        row = store.connector_delivery(f"connector:qq:{event_id}")
        if row and row["status"] == "delivered":
            return row
        await asyncio.sleep(0.01)
    pytest.fail(f"event {event_id} was not delivered")


@pytest.mark.asyncio
@pytest.mark.parametrize("config,event,accepted", [
    ({"allowedUsers": ["42"]}, _event(), True),
    ({"allowedUsers": ["43"]}, _event(), False),
    ({"allowedGroups": ["7"]}, _event(group_id=7), True),
    ({"allowedGroups": ["8"]}, _event(group_id=7), False),
    ({"allowedUsers": ["43"], "allowedGroups": ["7"]}, _event(group_id=7), False),
    ({"allowedGroups": ["7"]}, _event(), True),  # Group restrictions do not ban private chat.
])
async def test_allowlists_reject_before_turn_or_delivery(tmp_path, config, event, accepted) -> None:
    service = TurnService()
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    async with _client(_registry(**config), service, store) as client:
        response = await client.post(WEBHOOK, json=event)
    assert response.status_code == 200
    assert response.json()["accepted"] is accepted
    assert len(service.requests) == int(accepted)
    if not accepted:
        assert response.json()["reason"] == "not_allowlisted"
        assert store.connector_delivery("connector:qq:1") is None


@pytest.mark.asyncio
async def test_default_rate_limit_replay_window_expiry_and_session_isolation(tmp_path) -> None:
    now = [100.0]
    registry = _registry()
    registry._clock = lambda: now[0]
    service = TurnService()
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    async with _client(registry, service, store) as client:
        for event_id in range(1, 11):
            assert (await client.post(WEBHOOK, json=_event(event_id))).json()["accepted"]
        duplicate = await client.post(WEBHOOK, json=_event())
        assert duplicate.json()["duplicate"] is True
        for timestamp in (100.0, 159.999):
            now[0] = timestamp
            limited = await client.post(WEBHOOK, json=_event(11))
            assert limited.status_code == 200
            assert limited.json() == {"ok": True, "accepted": False, "reason": "rate_limited"}
            assert store.connector_delivery("connector:qq:11") is None
        isolated = await client.post(WEBHOOK, json=_event(12, user_id=43))
        assert isolated.json()["accepted"] is True
        now[0] = 160.0
        assert (await client.post(WEBHOOK, json=_event(11))).json()["accepted"] is True
    assert len(service.requests) == 12


@pytest.mark.asyncio
async def test_replay_without_delivery_store_does_not_consume_rate_quota() -> None:
    service = TurnService()
    async with _client(_registry(ratePerMinute=2), service) as client:
        assert (await client.post(WEBHOOK, json=_event())).json()["reply_sent"]
        duplicate = await client.post(WEBHOOK, json=_event())
        assert duplicate.json()["replayed"] is True
        assert (await client.post(WEBHOOK, json=_event(2))).json()["reply_sent"]
        assert (await client.post(WEBHOOK, json=_event(3))).json()["reason"] == "rate_limited"


@pytest.mark.asyncio
async def test_non_fast_ack_inflight_replay_shares_turn_and_quota(tmp_path) -> None:
    service = TurnService()
    service.release = asyncio.Event()
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    async with _client(_registry(ratePerMinute=2, maxConcurrent=1), service, store) as client:
        first = asyncio.create_task(client.post(WEBHOOK, json=_event()))
        while not service.requests:
            await asyncio.sleep(0)
        duplicate = asyncio.create_task(client.post(WEBHOOK, json=_event()))
        try:
            limited = await client.post(WEBHOOK, json=_event(2, user_id=43))
            assert limited.status_code == 200
            assert limited.json()["reason"] == "rate_limited"
            assert store.connector_delivery("connector:qq:2") is None
        finally:
            service.release.set()
        responses = await asyncio.gather(first, duplicate)
        assert all(response.status_code == 200 for response in responses)
        assert len(service.requests) == 1
        assert (await client.post(WEBHOOK, json=_event(3))).json()["reply_sent"] is True
        assert (await client.post(WEBHOOK, json=_event(4))).json()["reason"] == "rate_limited"


@pytest.mark.asyncio
@pytest.mark.parametrize("max_concurrent", [1, 2])
async def test_global_concurrency_fast_ack_duplicate_and_slot_release(tmp_path, max_concurrent) -> None:
    registry = _registry(maxConcurrent=max_concurrent, ratePerMinute=1)
    service = TurnService()
    service.release = asyncio.Event()
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    async with _client(registry, service, store, fast_ack=True) as client:
        try:
            for event_id in range(1, max_concurrent + 1):
                response = await client.post(WEBHOOK, json=_event(event_id, user_id=event_id))
                assert response.json()["queued"] is True
                assert store.connector_delivery(f"connector:qq:{event_id}") is not None
            duplicate = await client.post(WEBHOOK, json=_event(1, user_id=1))
            assert duplicate.json()["queued"] is True
            assert duplicate.json()["duplicate"] is True
            limited = await client.post(WEBHOOK, json=_event(20, user_id=20))
            assert limited.status_code == 200
            assert limited.json()["reason"] == "rate_limited"
            assert store.connector_delivery("connector:qq:20") is None
        finally:
            service.release.set()
        for event_id in range(1, max_concurrent + 1):
            await _delivered(store, event_id)
        response = await client.post(WEBHOOK, json=_event(20, user_id=20))
        assert response.json()["queued"] is True
        await _delivered(store, 20)
    assert len(service.requests) == max_concurrent + 1


@pytest.mark.asyncio
@pytest.mark.parametrize("persistent", [False, True])
async def test_disconnected_webhook_keeps_background_turn_cancellable(tmp_path, persistent) -> None:
    finished = asyncio.Event()

    class TrackedService(TurnService):
        async def execute(self, trigger, request):
            try:
                return await super().execute(trigger, request)
            finally:
                finished.set()

    service = TrackedService()
    service.release = asyncio.Event()
    store = TurnCommitStore(tmp_path / "turns.sqlite3") if persistent else None
    async with _client(_registry(maxConcurrent=1), service, store) as client:
        request = asyncio.create_task(client.post(WEBHOOK, json=_event()))
        try:
            async with asyncio.timeout(2):
                while not service.requests:
                    await asyncio.sleep(0)
            request.cancel()
            response = await request
            assert response.status_code == 409
            assert not finished.is_set()
            cancelled = await client.post("/api/system/connectors/qq/events/1/cancel")
            assert cancelled.status_code == 200
            assert cancelled.json()["cancelled"] is True
            assert finished.is_set()
            assert len(service.requests) == 1
            service.release.set()
            assert (await client.post(WEBHOOK, json=_event(2))).json()["reply_sent"] is True
        finally:
            service.release.set()
            if not request.done():
                request.cancel()
            await asyncio.gather(request, return_exceptions=True)
            await asyncio.wait_for(finished.wait(), timeout=2)


@pytest.mark.asyncio
async def test_enqueue_failure_releases_slot_and_does_not_consume_rate(tmp_path, monkeypatch) -> None:
    service = TurnService()
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    original = store.record_connector_turn_pending

    def fail_enqueue(*_args, **_kwargs):
        raise RuntimeError("test enqueue failed")

    async with _client(_registry(maxConcurrent=1, ratePerMinute=1), service, store, fast_ack=True) as client:
        monkeypatch.setattr(store, "record_connector_turn_pending", fail_enqueue)
        failed = await client.post(WEBHOOK, json=_event())
        assert failed.status_code == 503
        assert failed.json()["error"] == "connector_enqueue_failed"
        assert store.connector_delivery("connector:qq:1") is None
        monkeypatch.setattr(store, "record_connector_turn_pending", original)
        accepted = await client.post(WEBHOOK, json=_event(2))
        assert accepted.json()["queued"] is True
        await _delivered(store, 2)


@pytest.mark.asyncio
async def test_fast_ack_task_cancellation_releases_slot(tmp_path) -> None:
    service = TurnService()
    service.release = asyncio.Event()
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    async with _client(_registry(maxConcurrent=1), service, store, fast_ack=True) as client:
        try:
            assert (await client.post(WEBHOOK, json=_event())).json()["queued"] is True
            while not service.requests:
                await asyncio.sleep(0)
            cancelled = await client.post("/api/system/connectors/qq/events/1/cancel")
            assert cancelled.status_code == 200
            assert store.connector_delivery("connector:qq:1") is None
            assert (await client.post(WEBHOOK, json=_event(2))).json()["queued"] is True
        finally:
            service.release.set()
        await _delivered(store, 2)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["exception", "unknown_effect", "cancelled"])
async def test_worker_failure_always_releases_inflight_slot(tmp_path, failure) -> None:
    service = TurnService()
    service.error = failure == "exception"
    service.outcome = failure if failure != "exception" else "completed"
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    async with _client(_registry(maxConcurrent=1), service, store) as client:
        failed = await client.post(WEBHOOK, json=_event())
        assert failed.status_code == (502 if failure == "exception" else 409)
        if failure != "exception":
            assert store.connector_delivery("connector:qq:1") is None
        service.error = False
        service.outcome = "completed"
        assert (await client.post(WEBHOOK, json=_event(2))).json()["reply_sent"] is True


@pytest.mark.parametrize("config", [
    {"enabled": False}, {"allowedUsers": ["77"]}, {"allowedGroups": ["88"]},
])
@pytest.mark.parametrize("reply_available", [False, True])
@pytest.mark.asyncio
async def test_retry_rechecks_current_config_before_turn_or_send(tmp_path, config, reply_available) -> None:
    registry = _registry()
    service = TurnService()
    calls = []
    registry._http_post = lambda *args: calls.append(args) or {"status": "failed", "retcode": 100}
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    service.error = not reply_available
    async with _client(registry, service, store) as client:
        assert (await client.post(WEBHOOK, json=_event(group_id=7))).status_code == 502
        before = store.connector_delivery("connector:qq:1")
        registry.update_config("qq", config)
        service.error = False
        retried = await client.post("/api/system/connectors/qq/events/1/retry")
        assert retried.json().get("retried") is not True
        assert len(service.requests) == 1
        assert len(calls) == int(reply_available)
        assert store.connector_delivery("connector:qq:1") == before


@pytest.mark.asyncio
async def test_retry_shares_concurrent_admission_with_webhook_and_other_retries(tmp_path) -> None:
    registry = _registry(maxConcurrent=1)
    service = TurnService()
    service.error = True
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    async with _client(registry, service, store) as client:
        for event_id in (1, 2):
            assert (await client.post(WEBHOOK, json=_event(event_id))).status_code == 502
        service.error = False
        service.release = asyncio.Event()
        running = asyncio.create_task(client.post("/api/system/connectors/qq/events/1/retry"))
        try:
            for _ in range(100):
                if len(service.requests) == 3:
                    break
                await asyncio.sleep(0.01)
            assert len(service.requests) == 3
            for path, kwargs in [
                (WEBHOOK, {"json": _event(3)}),
                ("/api/system/connectors/qq/events/2/retry", {}),
            ]:
                limited = await asyncio.wait_for(client.post(path, **kwargs), timeout=1)
                assert limited.status_code == 200
                assert limited.json()["reason"] == "rate_limited"
            assert store.connector_delivery("connector:qq:3") is None
        finally:
            service.release.set()
            await running
        assert (await client.post("/api/system/connectors/qq/events/2/retry")).json()["retried"] is True
