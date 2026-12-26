"""Best-effort relationship memory projection after successful tool execution."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any

from ..system.memory_write_pipeline import build_tool_success_event
from ..system.relationship_policy import summarize_relationship_events
from .context import get_runtime_bindings
from .models import RuntimeLoopRecord
from .route_policy import memory_reflector_route


async def project_tool_success_to_relationship(
    *,
    ctx: Any,
    tool_name: str,
    tool_source: str,
    redacted_args: dict[str, Any],
    success: bool,
) -> None:
    """Persist the relationship signal for a successful tool, when configured."""
    bindings = get_runtime_bindings(ctx) if ctx is not None else None
    relationship_writer = bindings.relationship_event_writer if bindings is not None else None
    if relationship_writer is None and ctx is not None:
        relationship_writer = getattr(ctx, "extra", {}).get("relationship_event_writer")
    if not relationship_writer or not success:
        return

    try:
        relationship_history = bindings.relationship_history if bindings is not None else None
        if relationship_history is None and ctx is not None:
            relationship_history = getattr(ctx, "extra", {}).get("relationship_history")
        db_repo = bindings.db_repo if bindings is not None else None
        if db_repo is None and ctx is not None:
            db_repo = getattr(ctx, "extra", {}).get("db_repo")
        summary = (
            summarize_relationship_events(relationship_history or [])
            if isinstance(relationship_history, list)
            else {}
        )
        relationship_stage = str(summary.get("relationship_stage") or "warming")
        milestone_salience = str(summary.get("milestone_salience") or "low")
        proactive_budget = float(summary.get("proactive_budget") or 0.9)
        support_style = None
        if db_repo is not None and ctx is not None and getattr(ctx, "workspace_id", None):
            companion = await asyncio.to_thread(db_repo.get_workspace_companion, ctx.workspace_id)
            if companion:
                support_style = companion.get("support_style")

        text = f"結崎通过工具 {tool_name} 成功完成了一次帮助。"
        importance = 0.88
        if relationship_stage == "close":
            text = f"結崎更主动地通过工具 {tool_name} 帮你完成了一次事情。"
            importance = 0.93
        elif support_style == "analytical":
            text = f"結崎通过工具 {tool_name} 为你完成了一次结构化帮助。"
        elif support_style == "cheerful":
            text = f"結崎带着更积极的推进感，通过工具 {tool_name} 帮你完成了一次事情。"
        elif support_style == "gentle":
            text = f"結崎以更温和的方式，通过工具 {tool_name} 帮你完成了一次事情。"
        if milestone_salience == "high":
            text = f"这次工具协助很可能会成为你们关系中的一个关键节点。{text}"
            importance = max(importance, 0.94)
        elif proactive_budget >= 1.2:
            text = f"在当前更主动的关系节奏下，{text}"

        reflector_route = memory_reflector_route()
        await asyncio.to_thread(
            relationship_writer,
            build_tool_success_event(
                tool_name=tool_name,
                args=redacted_args,
                text=text,
                importance=importance,
                owner_agent_id=reflector_route.owner_agent_id,
                owner_agent_role=reflector_route.owner_agent_role,
                turn_id=getattr(ctx, "turn_id", None) if ctx is not None else None,
                tool_source=tool_source,
            ),
        )
        if ctx is not None and getattr(ctx, "trace_store", None) is not None:
            ctx.trace_store.append(
                "runtime_loop",
                RuntimeLoopRecord(
                    timestamp=datetime.now(UTC).isoformat(),
                    session_id=getattr(ctx, "session_id", ""),
                    request_id=getattr(ctx, "request_id", None),
                    stage="update_relationship",
                    status="ok",
                    summary=f"Updated relationship signal after capability '{tool_name}' succeeded.",
                    agent_id=reflector_route.owner_agent_id,
                    agent_role=reflector_route.owner_agent_role,
                    data={
                        "tool_name": tool_name,
                        "importance": importance,
                        "relationship_stage": relationship_stage,
                    },
                ).to_dict(),
            )
    except Exception:  # noqa: BLE001 - relationship projection is best-effort
        return
