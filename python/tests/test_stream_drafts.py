from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest
from _stream_draft_support import FakeTurnService, _blocking_service, _service
from modules.system.stream_drafts import StreamDraftService
from modules.system.stream_runtime import StreamRuntime
from routes.system_api import create_system_router


class FlakyTurnService(FakeTurnService):
    async def execute_context(self, _trigger: str, context: object) -> SimpleNamespace:
        self.calls += 1
        self.contexts.append(context)
        if self.calls == 1:
            return SimpleNamespace(
                context=SimpleNamespace(turn_id="turn:stream-draft-failed"),
                result=SimpleNamespace(reply="", outcome="failed", failure="provider_failed"),
            )
        return SimpleNamespace(
            context=SimpleNamespace(turn_id="turn:stream-draft-retry"),
            result=SimpleNamespace(reply="重试后的直播回复", outcome="completed", failure=None),
        )


def _flaky_service(tmp_path: Path) -> tuple[StreamRuntime, FlakyTurnService, StreamDraftService]:
    stream = StreamRuntime(events_path=tmp_path / "stream_events.json")
    turn_service = FlakyTurnService()
    host = SimpleNamespace(
        llm_client=object(),
        generation_mgr=object(),
        runtime=SimpleNamespace(
            tool_registry=object(),
            tool_executor=object(),
            step_executor=object(),
            scheduler=object(),
            trace_store=object(),
            plugin_manager=object(),
        ),
    )
    service = StreamDraftService(
        stream_runtime=stream,
        turn_service_provider=lambda: turn_service,
        runtime_provider=lambda: host,
        active_workspace_id_provider=lambda: "default",
        db_repo_provider=lambda: None,
        relationship_history_provider=list,
        relationship_summary_provider=dict,
        drafts_path=tmp_path / "stream_drafts.json",
    )
    return stream, turn_service, service


@pytest.mark.asyncio
async def test_generate_stream_draft_is_local_and_idempotent(tmp_path: Path) -> None:
    stream, turn_service, service = _service(tmp_path)
    queued = stream.enqueue_event({"kind": "chat", "text": "你好", "author": "viewer"})
    event_id = queued["event"]["eventId"]

    first = await service.generate({"eventId": event_id})
    second = await service.generate({"eventId": event_id})

    assert first["ok"] is True
    assert first["created"] is True
    assert first["draft"]["reply"] == "欢迎来到直播间！"
    assert first["draft"]["externalSideEffects"] is False
    assert first["draft"]["sent"] is False
    assert second["created"] is False
    assert second["draft"]["draftId"] == first["draft"]["draftId"]
    assert turn_service.calls == 1
    context = turn_service.contexts[0]
    assert context.extra["allowed_tool_names"] == []
    assert context.extra["tool_budget"] == 0
    assert context.extra["stream_draft"] is True


@pytest.mark.asyncio
async def test_failed_stream_draft_requires_explicit_retry_and_can_recover(tmp_path: Path) -> None:
    stream, turn_service, service = _flaky_service(tmp_path)
    event_id = stream.enqueue_event({"kind": "chat", "text": "请再说一次", "author": "viewer"})["event"]["eventId"]

    failed = await service.generate({"eventId": event_id})
    duplicate = await service.generate({"eventId": event_id})
    recovered = await service.generate({"eventId": event_id, "retry": True})

    assert failed["created"] is True
    assert failed["draft"]["status"] == "failed"
    assert duplicate["created"] is False
    assert duplicate["draft"]["draftId"] == failed["draft"]["draftId"]
    assert recovered["created"] is True
    assert recovered["draft"]["status"] == "generated"
    assert recovered["draft"]["reply"] == "重试后的直播回复"
    assert recovered["draft"]["requestId"] == failed["draft"]["requestId"]
    assert turn_service.calls == 2
    assert stream.actions()["actions"] == []


@pytest.mark.asyncio
async def test_consume_pending_drafts_is_bounded_and_idempotent(tmp_path: Path) -> None:
    stream, turn_service, service = _service(tmp_path)
    events = [
        stream.enqueue_event({"kind": "chat", "text": f"hello-{index}", "author": "viewer"})["event"]
        for index in range(3)
    ]

    first = await service.consume_pending({"limit": 2})
    second = await service.consume_pending({"limit": 2})

    assert first["ok"] is True
    assert first["attempted"] == 2
    assert first["created"] == 2
    assert len(first["drafts"]) == 2
    assert second["attempted"] == 1
    assert second["created"] == 1
    assert second["errors"] == []
    assert turn_service.calls == 3
    assert {draft["eventId"] for draft in first["drafts"]} == {event["eventId"] for event in events[:2]}


@pytest.mark.asyncio
async def test_consume_pending_rejects_workspace_mismatch_without_agent_call(tmp_path: Path) -> None:
    _stream, turn_service, service = _service(tmp_path)

    with pytest.raises(ValueError, match="active workspace") as error:
        await service.consume_pending({"workspaceId": "other", "limit": 1})

    assert getattr(error.value, "code", None) == "workspace_mismatch"
    assert turn_service.calls == 0


@pytest.mark.asyncio
async def test_missing_event_is_rejected_without_agent_call(tmp_path: Path) -> None:
    _stream, turn_service, service = _service(tmp_path)

    with pytest.raises(ValueError, match="stream event was not found") as error:
        await service.generate({"eventId": "missing-event"})

    assert getattr(error.value, "code", None) == "event_not_found"
    assert turn_service.calls == 0


@pytest.mark.asyncio
async def test_draft_delivery_status_is_idempotent_and_unknown_effect_is_not_sent(tmp_path: Path) -> None:
    stream, _turn_service, service = _service(tmp_path)
    queued = stream.enqueue_event({"kind": "chat", "text": "hello", "author": "viewer"})
    generated = await service.generate({"eventId": queued["event"]["eventId"]})
    draft_id = generated["draft"]["draftId"]

    unknown = service.mark_delivery(draft_id, "unknown_effect")
    assert unknown["sendStatus"] == "unknown_effect"
    assert unknown["sent"] is False
    repeated = service.mark_delivery(draft_id, "known_success")
    assert repeated["sendStatus"] == "known_success"
    assert repeated["sent"] is True
    # Once the provider has been confirmed, later error observations cannot
    # regress the durable draft state or invite an automatic retry.
    stable = service.mark_delivery(draft_id, "failed")
    assert stable["sendStatus"] == "known_success"
    assert stable["sent"] is True


def test_drafts_survive_restart_and_corrupt_records_are_ignored(tmp_path: Path) -> None:
    stream, _turn_service, service = _service(tmp_path)
    queued = stream.enqueue_event({"kind": "caption", "text": "caption", "author": "host"})
    draft_path = tmp_path / "stream_drafts.json"
    draft_path.write_text(
        '{"schemaVersion":"yuizaki.stream-drafts.v1","drafts":[{"draftId":"bad"}]}',
        encoding="utf-8",
    )
    assert service.snapshot()["drafts"] == []
    assert stream.get_event(queued["event"]["eventId"])["text"] == "caption"


def test_twitch_ingress_is_tagged_and_routes_expose_drafts_only() -> None:
    stream = StreamRuntime()
    result = stream.ingest_twitch_irc(":viewer!user PRIVMSG #channel :hello")
    assert result["queued"] is True
    event = stream.get_event(result["event"]["eventId"])
    assert event is not None
    assert event["source"] == "twitch"

    router = create_system_router(
        health_handler=dict,
        readiness_handler=dict,
        system_status_handler=dict,
        stream_drafts_handler=lambda _limit: {"drafts": []},
        stream_draft_generate_handler=lambda _payload: {"ok": True},
        stream_draft_consume_handler=lambda _payload: {"ok": True},
    )
    paths = {route.path for route in router.routes}
    assert "/api/system/stream/drafts" in paths
    assert "/api/system/stream/drafts/consume" in paths
    assert "/api/system/stream/drafts/{draft_id}/send" not in paths


@pytest.mark.asyncio
async def test_stream_draft_provider_error_does_not_persist_token_bearing_text(tmp_path: Path) -> None:
    stream, _turn_service, service = _service(tmp_path)
    event_id = stream.enqueue_event({"kind": "chat", "text": "hello", "author": "viewer"})["event"]["eventId"]

    class FailingTurn:
        def build_context(self, *_args, **_kwargs):
            return SimpleNamespace(extra={})

        async def execute_context(self, *_args, **_kwargs):
            raise RuntimeError("GET https://example.test/?token=secret-token Authorization: Bearer hidden")

    service._turn_service_provider = lambda: FailingTurn()
    result = await service.generate({"eventId": event_id})

    assert result["draft"]["outcome"] == "unknown_effect"
    assert result["draft"]["error"] == "stream_draft_provider_exception"
    serialized = (tmp_path / "stream_drafts.json").read_text(encoding="utf-8")
    assert "secret-token" not in serialized
    assert "Bearer hidden" not in serialized


@pytest.mark.asyncio
async def test_manual_draft_generation_is_single_flight_per_service(tmp_path: Path) -> None:
    stream, turn_service, service = _blocking_service(tmp_path)
    queued = stream.enqueue_event({"kind": "chat", "text": "hello", "author": "viewer"})
    event_id = queued["event"]["eventId"]

    first = asyncio.create_task(service.generate({"eventId": event_id}))
    await asyncio.wait_for(turn_service.started.wait(), timeout=1)
    second = asyncio.create_task(service.generate({"eventId": event_id}))
    await asyncio.sleep(0)
    assert not second.done()
    assert turn_service.calls == 1

    turn_service.release.set()
    first_result, second_result = await asyncio.gather(first, second)
    assert first_result["created"] is True
    assert second_result["created"] is False
    assert turn_service.calls == 1
