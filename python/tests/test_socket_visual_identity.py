from types import SimpleNamespace

import socket_server_visual
import socket_server_visual_capture

from socket_server_visual import VisualContextMixin


def _identity() -> dict[str, object]:
    return {
        "frame_id": "frame-1",
        "workspace_id": "workspace-1",
        "session_id": "session-1",
        "turn_id": "turn-1",
        "request_id": "request-1",
        "generation_id": "generation-1",
        "interruption_epoch": 3,
    }


def test_visual_frame_identity_requires_all_current_turn_fields() -> None:
    identity = _identity()
    assert VisualContextMixin._visual_frame_matches_identity(
        identity,
        expected_frame_id="frame-1",
        workspace_id="workspace-1",
        session_id="session-1",
        turn_id="turn-1",
        request_id="request-1",
        generation_id="generation-1",
        interruption_epoch=3,
    )
    assert not VisualContextMixin._visual_frame_matches_identity(
        {**identity, "request_id": "other"},
        expected_frame_id="frame-1",
        workspace_id="workspace-1",
        session_id="session-1",
        turn_id="turn-1",
        request_id="request-1",
        generation_id="generation-1",
        interruption_epoch=3,
    )
    assert not VisualContextMixin._visual_frame_matches_identity(
        identity,
        expected_frame_id="frame-1",
        workspace_id="workspace-1",
        session_id="session-1",
        turn_id="turn-1",
        request_id="request-1",
        generation_id="generation-1",
        interruption_epoch=-1,
    )


def test_visual_frame_context_uses_context_identity() -> None:
    context = SimpleNamespace(
        workspace_id="workspace-1",
        session_id="session-1",
        request_id="request-1",
        extra={"turn_id": "turn-1", "generation_id": "generation-1", "interruption_epoch": 3},
    )
    assert VisualContextMixin._visual_frame_matches_context(_identity(), context, expected_frame_id="frame-1")


def test_visual_capture_identity_rejects_terminal_or_mismatched_requests() -> None:
    request = {"sid": "sid-1", **_identity()}
    assert VisualContextMixin._visual_capture_identity_matches(request, "sid-1", _identity())
    assert not VisualContextMixin._visual_capture_identity_matches(
        {**request, "visual_job_terminal": True}, "sid-1", _identity()
    )
    assert not VisualContextMixin._visual_capture_identity_matches(request, "sid-2", _identity())


def test_visual_analysis_decision_honors_inflight_and_change_cooldown(monkeypatch) -> None:
    monkeypatch.setattr(socket_server_visual.time, "monotonic", lambda: 100.0)
    state = SimpleNamespace(
        _visual_analysis_tasks={},
        _visual_analysis_last_started={"sid-1": 99.0},
        _visual_analysis_last_completed={"sid-1": 99.5},
    )
    assert VisualContextMixin._visual_analysis_decision(state, "sid-1", {"change_score": 0.5}) == (
        False,
        "analysis_cooldown",
    )
    state._visual_analysis_tasks["sid-1"] = SimpleNamespace(done=lambda: False)
    assert VisualContextMixin._visual_analysis_decision(state, "sid-1", {"change_score": 0.5}) == (
        False,
        "analysis_in_flight",
    )


def test_expired_visual_frame_is_discarded_and_job_is_closed(monkeypatch) -> None:
    monkeypatch.setattr(socket_server_visual_capture.time, "time", lambda: 100.0)
    completed = []
    state = SimpleNamespace(
        _latest_visual_frames={"sid-1": {"received_at": 1.0, "frame_id": "frame-1"}},
        _complete_visual_job=lambda frame, **kwargs: completed.append((frame, kwargs)),
    )
    assert VisualContextMixin._latest_visual_frame_for_sid(state, "sid-1") is None
    assert state._latest_visual_frames == {}
    assert completed == [(
        {"received_at": 1.0, "frame_id": "frame-1"},
        {"status": "cancelled", "phase": "discarded", "reason": "frame_expired"},
    )]
