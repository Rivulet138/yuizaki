"""Schedule-triggered context construction for the Socket.IO server."""
from __future__ import annotations

from typing import Any

from modules.agent.context import AgentRequestContext
from modules.agent.schedule_store import ScheduledTask


def build_schedule_context(server: Any, task: ScheduledTask) -> AgentRequestContext:
    """Build the scheduler context from the server's current runtime services."""
    ctx = AgentRequestContext(
        sid="scheduler",
        session_id=f"schedule:{task.id}",
        messages=[
            {
                "role": "system",
                "content": "这是一个由调度器触发的任务，不是用户即时输入。",
            },
            {
                "role": "user",
                "content": task.prompt,
            },
        ],
        llm_client=server.llm_client,
        generation_mgr=server.generation_mgr,
        tool_registry=server.tool_registry,
        tool_executor=server.tool_executor,
        step_executor=server.step_executor,
        scheduler=server.scheduler,
        trace_store=server.trace_store,
        plugin_manager=server.plugin_manager,
    )
    server._bind_ctx_runtime(ctx)
    return ctx
