"""Shared projections and event logging for tool execution jobs."""
from __future__ import annotations

import re
import time
from typing import Any

from .companion_events import CompanionJobCapacityError, CompanionJobEventLog

_RESULT_SUMMARY_LIMIT = 360


def bounded_result_summary(content: Any) -> str:
    """Keep user-visible job summaries short without retaining raw tool output."""
    text = re.sub(r"\s+", " ", str(content or "").strip())
    if len(text) <= _RESULT_SUMMARY_LIMIT:
        return text
    return f"{text[:_RESULT_SUMMARY_LIMIT - 3].rstrip()}..."


def append_tool_job_event(
    job_event_log: CompanionJobEventLog | None,
    *,
    ctx: Any,
    status: str,
    job_id: str,
    run_id: str,
    request_id: str,
    source: str,
    tool_name: str,
    progress: float | None = None,
    error: str | None = None,
    data: dict[str, Any] | None = None,
) -> bool:
    log = job_event_log
    if log is None and ctx is not None:
        log = getattr(ctx, "extra", {}).get("job_event_log")
    if log is None:
        return True
    event_data: dict[str, Any] = {"toolName": tool_name, **(data or {})}
    if progress is not None:
        event_data["progress"] = max(0.0, min(1.0, float(progress)))
    if error:
        event_data["error"] = error
    try:
        log.append(
            workspace_id=str(getattr(ctx, "workspace_id", None) or getattr(ctx, "extra", {}).get("active_workspace_id", "default")),
            session_id=str(getattr(ctx, "session_id", None) or "tool"),
            turn_id=str(getattr(ctx, "extra", {}).get("turn_id") or f"turn:{request_id}"),
            job_id=job_id,
            run_id=run_id,
            request_id=request_id,
            interruption_epoch=int(getattr(ctx, "extra", {}).get("interruption_epoch", 0) or 0),
            source=source,
            timestamp=time.time(),
            status=status,
            data=event_data,
        )
    except CompanionJobCapacityError:
        return False
    return True
