from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from modules.agent.companion_events import CompanionJobEventLog
from modules.system.companion_runtime import build_companion_runtime_snapshot
from modules.system.heartbeat import HeartbeatScheduler
from modules.system.runtime_companion_endpoints import build_heartbeat_status_endpoint
from routes.system_api import create_system_router


def test_heartbeat_reads_requested_role_and_only_scoped_events():
    jobs = CompanionJobEventLog()
    scheduler = HeartbeatScheduler(job_event_log=jobs)
    scheduler.state.tick_count = 42
    scheduler.state.persona = {"mood": "global mood", "energy": 1, "affinity": 1}
    scheduler.state.events = [
        {"workspace_id": "alpha", "companion_id": "current", "tick": 7},
        {"workspace_id": "alpha", "companion_id": "previous", "tick": 8},
        {"workspace_id": "beta", "companion_id": "current", "tick": 9},
        {"tick": 10},
    ]
    scheduler.set_proactive_outcome_observer(lambda *_: True)
    for workspace_id in ("alpha", "beta"):
        assert scheduler.emit_proactive_opportunity(
            {"source_kind": "completed_turn_followup", "job_id": workspace_id},
            workspace_id=workspace_id,
        )
    companion = {"id": "current", "emotion_state": "calm", "energy_state": 0, "affinity_state": 0.2}
    repo = SimpleNamespace(get_workspace_companion=lambda workspace_id: companion if workspace_id == "alpha" else None)
    app = FastAPI()
    app.include_router(create_system_router(
        dict, dict, dict,
        heartbeat_status_handler=build_heartbeat_status_endpoint(
            heartbeat_scheduler_provider=lambda: scheduler,
            active_workspace_id_provider=lambda: "beta",
            db_repo_provider=lambda: repo,
        ),
    ))

    with TestClient(app) as client:
        response = client.get("/api/system/heartbeat", params={"workspace_id": "alpha"})
        assert response.status_code == 200
        snapshot = response.json()
        assert snapshot["workspace_id"] == "alpha"
        assert snapshot["running"] is False
        assert snapshot["tick_count"] == 42
        assert snapshot["persona"] == {"mood": "calm", "energy": 0, "affinity": 0.2}
        assert [event["tick"] for event in snapshot["events"]] == [7]
        assert [event["job_id"] for event in snapshot["behavior_events"]] == ["alpha"]
        assert len(snapshot["goals"]) == 1
        empty = client.get("/api/system/heartbeat").json()
        assert empty["workspace_id"] == "beta"
        assert empty["persona"] is None
        assert empty["events"] == []

    runtime = build_companion_runtime_snapshot(
        active_workspace_id="alpha", db_repo=repo, heartbeat_scheduler=scheduler,
        memory_state=SimpleNamespace(store=SimpleNamespace(list_documents=list)),
        summarize_relationship_events=lambda _: {}, is_relationship_milestone=lambda _: False,
        job_event_log=jobs,
    )
    assert [event["job_id"] for event in runtime["heartbeat"]["behavior_events"]] == ["alpha"]
    assert "alpha" in runtime["jobs"]["active_job_ids"]


@pytest.mark.asyncio
async def test_tick_tags_actual_role_and_does_not_use_previous_workspace_persona(monkeypatch):
    monkeypatch.setattr("modules.system.heartbeat.evaluate_proactive_policy", lambda **_: {})
    monkeypatch.setattr("modules.system.heartbeat.build_base_behavior_event", lambda **_: {"type": "suggestion"})
    monkeypatch.setattr(
        "modules.system.heartbeat.apply_behavior_modifiers",
        lambda event, *, recall_count, **_: {**event, "recall_count": recall_count},
    )
    workspace = "alpha"
    companions = {"alpha": {"id": "a", "energy_state": 0.7, "affinity_state": 0.9}, "beta": {"id": "b"}}
    scheduler = HeartbeatScheduler(
        workspace_id_provider=lambda: workspace, companion_provider=companions.get,
        trace_provider=lambda: {"workspace_id": "beta", "layers": [], "recall_count": 4},
    )
    await scheduler._tick()
    workspace = "beta"
    await scheduler._tick()
    assert [(event["workspace_id"], event["companion_id"]) for event in scheduler.state.events] == [
        ("alpha", "a"), ("beta", "b"),
    ]
    assert [event["workspace_id"] for event in scheduler.state.behavior_events] == ["alpha", "beta"]
    assert [event["recall_count"] for event in scheduler.state.behavior_events] == [0, 4]
    assert scheduler.state.events[-1]["persona"] == {"mood": "neutral", "energy": 0.99, "affinity": 0.502}
