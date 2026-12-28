"""Companion, heartbeat, and activity frame endpoints."""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

from fastapi.responses import JSONResponse

activity_logger = logging.getLogger("yuizaki.activity")


def build_activity_frame_endpoints(
    *,
    service_provider: Callable[[], Any],
    active_workspace_id_provider: Callable[[], str],
) -> dict[str, Callable[..., Any]]:
    """Bind each operation to its explicit workspace; retain the provider for constructor compatibility."""
    def _service() -> Any:
        service = service_provider()
        if service is None:
            raise RuntimeError("activity frame service is not initialized")
        return service

    def get_settings(workspace_id: str) -> dict[str, Any]:
        return _service().get_settings(workspace_id)

    def patch_settings(workspace_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        result = _service().patch_settings(workspace_id, payload)
        activity_logger.info("Proactive activity settings updated")
        return result

    def list_frames(workspace_id: str, limit: int = 50) -> dict[str, Any]:
        return _service().list_frames(workspace_id, limit)

    def rebuild(workspace_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        extra = set(payload) - {"limit"}
        if extra:
            raise ValueError(f"unknown rebuild fields: {', '.join(sorted(extra))}")
        limit = payload.get("limit", 1000)
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 10000:
            raise ValueError("limit must be an integer between 1 and 10000")
        return _service().rebuild(workspace_id, limit)

    def delete_frame(workspace_id: str, frame_id: str) -> dict[str, Any]:
        if not _service().delete_frame(workspace_id, frame_id):
            raise LookupError("activity frame was not found")
        return {"ok": True, "frameId": frame_id}

    def feedback(workspace_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return _service().feedback(workspace_id, payload)

    def feedback_opportunity(workspace_id: str) -> dict[str, Any]:
        return _service().feedback_opportunity(workspace_id)

    def feedback_summary(workspace_id: str) -> dict[str, Any]:
        return _service().feedback_summary(workspace_id)

    return {
        "get_settings": get_settings,
        "patch_settings": patch_settings,
        "list_frames": list_frames,
        "rebuild": rebuild,
        "delete_frame": delete_frame,
        "feedback": feedback,
        "feedback_opportunity": feedback_opportunity,
        "feedback_summary": feedback_summary,
    }


def build_companion_runtime_endpoint(*, snapshot_provider: Callable[[int], dict[str, Any]]) -> Callable[[int], dict[str, Any]]:
    def _endpoint(limit: int = 8) -> dict[str, Any]:
        return snapshot_provider(limit)

    return _endpoint


def build_companion_opportunity_outcome_endpoint(
    *, heartbeat_scheduler_provider: Callable[[], Any]
) -> Callable[[str, dict[str, Any]], JSONResponse | dict[str, Any]]:
    def _endpoint(job_id: str, payload: dict[str, Any]) -> JSONResponse | dict[str, Any]:
        scheduler = heartbeat_scheduler_provider()
        if scheduler is None:
            return JSONResponse({"error": "heartbeat_scheduler_not_initialized"}, status_code=503)
        request_id = str(payload.get("request_id") or "").strip()
        outcome = str(payload.get("outcome") or "").strip().lower()
        reason = str(payload.get("reason") or "").strip() or None
        if not request_id or outcome not in {"delivered", "suppressed", "expired", "cancelled", "failed"}:
            return JSONResponse({"error": "invalid_opportunity_outcome"}, status_code=422)
        accepted = scheduler.resolve_opportunity(
            job_id=job_id,
            request_id=request_id,
            outcome=outcome,
            reason=reason,
        )
        if not accepted:
            return JSONResponse({"error": "opportunity_not_active"}, status_code=409)
        return {"ok": True, "job_id": job_id, "request_id": request_id, "outcome": outcome}

    return _endpoint


def build_heartbeat_goal_cancel_endpoint(*, heartbeat_scheduler_provider: Callable[[], Any]) -> Callable[[str, dict[str, Any]], JSONResponse | dict[str, Any]]:
    def _endpoint(goal_id: str, payload: dict[str, Any]) -> JSONResponse | dict[str, Any]:
        scheduler = heartbeat_scheduler_provider()
        if scheduler is None:
            return JSONResponse({"error": "heartbeat_scheduler_not_initialized"}, status_code=503)
        reason = str(payload.get("reason") or "cancelled").strip() or "cancelled"
        if not scheduler.cancel_goal(goal_id, reason=reason):
            return JSONResponse({"error": "goal_not_cancellable", "goal_id": goal_id}, status_code=409)
        return {"ok": True, "goal_id": str(goal_id), "reason": reason}
    return _endpoint


def project_workspace_heartbeat(scheduler: Any, workspace_id: str, companion: dict[str, Any] | None) -> dict[str, Any]:
    companion_id = companion.get("id") if companion else None
    state = scheduler.state if scheduler is not None else None

    def in_role_scope(event: dict[str, Any]) -> bool:
        return bool(companion_id and event.get("companion_id") == companion_id)

    relationship = (state.last_relationship_snapshot or {}) if state is not None else {}
    if relationship.get("workspace_id") != workspace_id or not in_role_scope(relationship):
        relationship = {}
    return {
        "running": state.running if state is not None else False,
        "interval_seconds": state.interval_seconds if state is not None else 0,
        "tick_count": state.tick_count if state is not None else 0,
        "last_tick_at": state.last_tick_at if state is not None else None,
        "persona": {
            "mood": companion.get("emotion_state"),
            "energy": companion.get("energy_state"),
            "affinity": companion.get("affinity_state"),
        } if companion_id and companion else None,
        "events": [event for event in state.events if event.get("workspace_id") == workspace_id and in_role_scope(event)] if state is not None else [],
        "behavior_events": [
            event for event in state.behavior_events
            if event.get("workspace_id") == workspace_id
            and (in_role_scope(event) or (event.get("companion_id") is None and event.get("source_kind") == "completed_turn_followup"))
        ] if state is not None else [],
        "goals": [goal for goal in scheduler.goal_snapshot() if goal.get("workspace_id") == workspace_id]
        if scheduler is not None and hasattr(scheduler, "goal_snapshot") else [],
        "proactive_state": relationship.get("proactive_state"),
        "behavior_profile": relationship.get("behavior_profile"),
    }


def build_heartbeat_status_endpoint(
    *,
    heartbeat_scheduler_provider: Callable[[], Any],
    active_workspace_id_provider: Callable[[], str],
    db_repo_provider: Callable[[], Any],
) -> Callable[[str | None], JSONResponse | dict[str, Any]]:
    def _endpoint(workspace_id: str | None = None) -> JSONResponse | dict[str, Any]:
        heartbeat_scheduler = heartbeat_scheduler_provider()
        if heartbeat_scheduler is None:
            return JSONResponse({"error": "heartbeat_scheduler_not_initialized"}, status_code=503)

        db_repo = db_repo_provider()
        active_workspace_id = active_workspace_id_provider()
        resolved_workspace_id = workspace_id if workspace_id is not None else active_workspace_id
        companion = db_repo.get_workspace_companion(resolved_workspace_id) if db_repo else None
        return {
            **project_workspace_heartbeat(heartbeat_scheduler, resolved_workspace_id, companion),
            "workspace_id": resolved_workspace_id,
            "active_workspace_id": active_workspace_id,
            "active_companion": companion,
        }

    return _endpoint
