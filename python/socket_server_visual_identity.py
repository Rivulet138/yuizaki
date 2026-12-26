"""Pure identity checks for desktop visual frames and capture requests."""
from __future__ import annotations

from collections.abc import Mapping

from modules.agent.context import AgentRequestContext
from socket_server_payloads import _as_int, _as_text


def visual_frame_matches_context(
    frame: Mapping[str, object],
    ctx: AgentRequestContext,
    *,
    expected_frame_id: str,
) -> bool:
    return visual_frame_matches_identity(
        frame,
        expected_frame_id=expected_frame_id,
        workspace_id=_as_text(ctx.workspace_id),
        session_id=_as_text(ctx.session_id),
        turn_id=_as_text(ctx.extra.get("turn_id")),
        request_id=_as_text(ctx.request_id),
        generation_id=_as_text(ctx.extra.get("generation_id")),
        interruption_epoch=_as_int(ctx.extra.get("interruption_epoch"), -2),
    )


def visual_frame_matches_identity(
    frame: Mapping[str, object],
    *,
    expected_frame_id: str,
    workspace_id: str,
    session_id: str,
    turn_id: str,
    request_id: str,
    generation_id: str,
    interruption_epoch: int,
) -> bool:
    if not all((expected_frame_id, workspace_id, session_id, turn_id, request_id, generation_id)) or interruption_epoch < 0:
        return False
    return all((
        _as_text(frame.get("frame_id")) == expected_frame_id,
        _as_text(frame.get("workspace_id")) == workspace_id,
        _as_text(frame.get("session_id")) == session_id,
        _as_text(frame.get("turn_id")) == turn_id,
        _as_text(frame.get("request_id")) == request_id,
        _as_text(frame.get("generation_id")) == generation_id,
        _as_int(frame.get("interruption_epoch"), -1) == interruption_epoch,
    ))


def visual_capture_identity_matches(request: Mapping[str, object], sid: str, data: Mapping[str, object]) -> bool:
    return request.get("visual_job_terminal") is not True and all((
        _as_text(request.get("sid")) == sid,
        _as_text(request.get("workspace_id")) == _as_text(data.get("workspace_id")),
        _as_text(request.get("session_id")) == _as_text(data.get("session_id")),
        _as_text(request.get("turn_id")) == _as_text(data.get("turn_id")),
        _as_text(request.get("request_id")) == _as_text(data.get("request_id")),
        _as_text(request.get("frame_id")) == _as_text(data.get("frame_id")),
        _as_text(request.get("generation_id")) == _as_text(data.get("generation_id")),
        _as_int(request.get("interruption_epoch"), 0) == _as_int(data.get("interruption_epoch"), 0),
    ))
