from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from _stream_draft_support import FakeTurnService, _blocking_service, _service
from modules.system.stream_runtime import StreamRuntime


@pytest.mark.asyncio
async def test_twitch_ingress_to_local_draft_has_no_external_side_effects(tmp_path: Path) -> None:
    stream, turn_service, service = _service(tmp_path)
    received = stream.ingest_twitch_irc(":viewer!user PRIVMSG #channel :请介绍一下今天的内容")
    event_id = received["event"]["eventId"]
    consumer = service.configure_consumer(
        state_path=tmp_path / "stream_draft_consumer.json",
        max_per_run=1,
    )
    consumer.set_enabled(True)
    stream.set_takeover(False)

    result = await consumer.consume_once()

    assert result["consumed"] == 1
    assert result["failures"] == 0
    assert turn_service.calls == 1
    event = stream.get_event(event_id)
    assert event is not None
    assert event["source"] == "twitch"
    assert event["draftState"] == "generated"
    drafts = service.snapshot()["drafts"]
    assert len(drafts) == 1
    assert drafts[0]["eventId"] == event_id
    assert drafts[0]["externalSideEffects"] is False
    assert drafts[0]["sent"] is False
    assert stream.actions()["actions"] == []


@pytest.mark.asyncio
async def test_opt_in_consumer_persists_state_and_respects_human_takeover(tmp_path: Path) -> None:
    stream, turn_service, service = _service(tmp_path)
    queued = stream.enqueue_event({"kind": "chat", "text": "hello", "author": "viewer"})
    consumer = service.configure_consumer(
        state_path=tmp_path / "stream_draft_consumer.json",
        interval_seconds=0.1,
        max_per_run=1,
    )
    consumer.set_enabled(True)

    stream.set_takeover(True)
    paused = await consumer.consume_once()
    assert paused["skipped"] == "human_takeover"
    assert turn_service.calls == 0

    stream.set_takeover(False)
    consumed = await consumer.consume_once()
    assert consumed["consumed"] == 1
    assert consumed["failures"] == 0
    assert turn_service.calls == 1
    assert stream.get_event(queued["event"]["eventId"])["draftState"] == "generated"
    assert consumer.snapshot()["enabled"] is True

    restarted_stream, _restarted_turn, restarted_service = _service(tmp_path)
    restarted_consumer = restarted_service.configure_consumer(state_path=tmp_path / "stream_draft_consumer.json")
    assert restarted_consumer.snapshot()["enabled"] is True
    assert restarted_stream.get_event(queued["event"]["eventId"])["draftState"] == "generated"


@pytest.mark.asyncio
async def test_draft_consumer_is_opt_in_budgeted_and_idempotent(tmp_path: Path) -> None:
    stream, turn_service, service = _service(tmp_path)
    first = stream.enqueue_event({"kind": "chat", "text": "one", "author": "a"})
    second = stream.enqueue_event({"kind": "chat", "text": "two", "author": "b"})
    consumer = service.configure_consumer(state_path=tmp_path / "consumer.json", max_per_run=1)

    disabled = await consumer.consume_once()
    assert disabled["skipped"] == "disabled"
    assert turn_service.calls == 0
    consumer.set_enabled(True)
    stream.set_takeover(False)
    result = await consumer.consume_once()
    assert result["consumed"] == 1
    assert turn_service.calls == 1
    assert stream.get_event(first["event"]["eventId"])["draftState"] == "generated"
    assert stream.get_event(second["event"]["eventId"])["draftState"] == "pending"
    await consumer.consume_once()
    assert turn_service.calls == 2
    await consumer.consume_once()
    assert turn_service.calls == 2


@pytest.mark.asyncio
async def test_draft_consumer_lifecycle_is_opt_in_and_cancellable(tmp_path: Path) -> None:
    _stream, _turn_service, service = _service(tmp_path)
    consumer = service.configure_consumer(
        state_path=tmp_path / "consumer.json",
        interval_seconds=0.1,
    )

    disabled = await consumer.start()
    assert disabled["enabled"] is False
    assert disabled["running"] is False

    consumer.set_enabled(True)
    started = await consumer.start()
    assert started["enabled"] is True
    assert started["running"] is True

    stopped = await consumer.stop()
    assert stopped["running"] is False
    assert (await consumer.stop())["running"] is False


@pytest.mark.asyncio
async def test_draft_consumer_respects_human_takeover_and_restart_recovery(tmp_path: Path) -> None:
    stream, turn_service, service = _service(tmp_path)
    queued = stream.enqueue_event({"kind": "chat", "text": "hello", "author": "viewer"})
    state_path = tmp_path / "consumer.json"
    consumer = service.configure_consumer(state_path=state_path)
    consumer.set_enabled(True)
    blocked = await consumer.consume_once()
    assert blocked["skipped"] == "human_takeover"
    assert turn_service.calls == 0
    stream.set_takeover(False)
    claimed = stream.claim_next_draft_event()
    assert claimed is not None and claimed["draftState"] == "processing"
    # A fresh runtime turns an interrupted processing claim back into pending.
    restarted = StreamRuntime(events_path=tmp_path / "stream_events.json")
    assert restarted.get_event(queued["event"]["eventId"])["draftState"] == "pending"
    await consumer.stop()


@pytest.mark.asyncio
async def test_draft_consumer_serializes_concurrent_passes(tmp_path: Path) -> None:
    stream, turn_service, service = _blocking_service(tmp_path)
    stream.enqueue_event({"kind": "chat", "text": "one", "author": "a"})
    stream.enqueue_event({"kind": "chat", "text": "two", "author": "b"})
    consumer = service.configure_consumer(max_per_run=1)
    consumer.set_enabled(True)
    stream.set_takeover(False)

    first = asyncio.create_task(consumer.consume_once())
    await asyncio.wait_for(turn_service.started.wait(), timeout=1)
    second = asyncio.create_task(consumer.consume_once())
    await asyncio.sleep(0)
    assert not second.done()
    assert turn_service.max_active == 1

    turn_service.release.set()
    await asyncio.gather(first, second)
    assert turn_service.calls == 2
    assert turn_service.max_active == 1


@pytest.mark.asyncio
async def test_draft_consumer_cancellation_releases_processing_claim(tmp_path: Path) -> None:
    stream, turn_service, service = _blocking_service(tmp_path)
    queued = stream.enqueue_event({"kind": "chat", "text": "hello", "author": "viewer"})
    consumer = service.configure_consumer()
    consumer.set_enabled(True)
    stream.set_takeover(False)

    task = asyncio.create_task(consumer.consume_once())
    await asyncio.wait_for(turn_service.started.wait(), timeout=1)
    assert stream.get_event(queued["event"]["eventId"])["draftState"] == "processing"

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert stream.get_event(queued["event"]["eventId"])["draftState"] == "pending"

    # A later pass can claim the event again after the interrupted turn.
    replacement = FakeTurnService()
    service._turn_service_provider = lambda: replacement
    result = await consumer.consume_once()
    assert result["consumed"] == 1
    assert replacement.calls == 1
