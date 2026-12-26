from types import SimpleNamespace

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
