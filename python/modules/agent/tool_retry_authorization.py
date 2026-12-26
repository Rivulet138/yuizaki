from __future__ import annotations

from typing import Any

from .tool_registry import ToolRegistry, tool_may_change_state


def validate_retry_request(
    *,
    registry: ToolRegistry,
    job_event_log: Any,
    tool_name: str,
    args: dict[str, Any],
    ctx: Any,
    run_id: str | None,
    job_id: str | None,
) -> tuple[dict[str, Any] | None, str | None]:
    """Validate a retry against the server-owned terminal job record.

    Retry identifiers and retryability are control-plane facts.  They must
    never be accepted from an untrusted Socket.IO payload merely because
    the payload says ``retry=true``.
    """
    log = job_event_log
    if log is None and ctx is not None:
        log = getattr(ctx, "extra", {}).get("job_event_log")
    workspace_id = str(
        getattr(ctx, "workspace_id", None)
        or (getattr(ctx, "extra", {}).get("active_workspace_id") if ctx is not None else None)
        or "default"
    )
    if log is None or not job_id or not run_id:
        return None, "retry_authorization_unavailable"
    original = log.latest(str(job_id), workspace_id)
    if original is None:
        return None, "retry_job_not_found"
    data = dict(original.get("data") or {})
    original_args = data.get("args")
    original_tool = str(data.get("toolName") or "")
    original_run_id = str(original.get("runId") or "")
    original_request_id = str(original.get("requestId") or "")
    effect_outcome = str(data.get("effectOutcome") or "")
    terminal_status = str(original.get("status") or "")
    if (
        original.get("workspaceId") != workspace_id
        or original_tool != tool_name
        or original_run_id != str(run_id)
        or not isinstance(original_args, dict)
        or original_args != args
        or data.get("replayArgsAvailable") is not True
        or terminal_status not in {"completed", "failed", "cancelled", "interrupted", "unknown_effect"}
    ):
        return None, "retry_job_identity_mismatch"
    tool = registry.get(tool_name)
    if tool is None:
        return None, "retry_tool_not_available"
    unknown_write = effect_outcome == "unknown_effect" and tool_may_change_state(tool)
    if data.get("retryable") is not True and not unknown_write:
        return None, "retry_not_authorized"
    return {
        "originalJobId": str(job_id),
        "originalRunId": original_run_id,
        "originalRequestId": original_request_id,
        "originalEffectOutcome": effect_outcome,
        "forceConfirmation": unknown_write,
    }, None
