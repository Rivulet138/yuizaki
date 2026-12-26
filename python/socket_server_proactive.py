"""Agent-plugin proactive socket turn dispatch."""
from __future__ import annotations

import uuid
from typing import Any

from modules.agent.context import AgentRequestContext
from socket_server_payloads import (
    _agent_result_payload,
    _as_text,
    _event_payload,
    _generation_identity,
    _proactive_session_id,
)
from socket_events import AgentEvents, LLMEvents, LLMFinalData, PetEvents, SystemEvents


async def dispatch_plugin_proactive_message(
    server: Any,
    *,
    plugin_id: str,
    message: str,
    session_id: str = "plugin-proactive",
    sid: str | None = None,
    pet_control_context: dict[str, object] | None = None,
    source: str | None = None,
    metadata: dict[str, object] | None = None,
) -> dict[str, object]:
    target_sid = self._resolve_target_sid(sid)
    if not target_sid:
        raise RuntimeError("no active socket session for proactive dispatch")
    llm_client = self.llm_client
    generation_mgr = self.generation_mgr
    if llm_client is None or generation_mgr is None:
        raise RuntimeError("LLM or generation manager not initialized")

    proactive_metadata = metadata or {}
    requested_workspace_id = _as_text(
        proactive_metadata.get("workspace_id")
        or proactive_metadata.get("workspaceId")
    ).strip()
    workspace_id, workspace_valid = self._resolve_socket_workspace_id(
        requested_workspace_id or None
    )
    if not workspace_valid or not workspace_id:
        raise RuntimeError("proactive workspace does not match the active workspace")

    caller_session_id = (
        ""
        if not session_id or session_id == "plugin-proactive"
        else _as_text(session_id).strip()
    )
    request_id = f"req_plugin_{plugin_id}_{uuid.uuid4().hex[:8]}"
    runtime_session_id = _proactive_session_id(
        workspace_id,
        _as_text(plugin_id).strip(),
        caller_session_id,
    )
    gen = generation_mgr.start(
        runtime_session_id,
        turn_id=f"turn_{request_id}",
        request_id=request_id,
        envelope_version=1,
    )
    self._bind_generation_to_sid(target_sid, gen)

    async def _permission_request_cb(**payload: object) -> None:
        permission_request_id = payload.get("request_id")
        tool_name = payload.get("tool_name")
        if isinstance(permission_request_id, str) and tool_name:
            self._permission_request_resolved_map.pop(permission_request_id, None)
            self._permission_request_tool_map[permission_request_id] = str(tool_name)
            self._permission_request_scope_map[permission_request_id] = str(
                payload.get("permission_scope") or f"workspace:{workspace_id}"
            )
            self._permission_request_sid_map[permission_request_id] = target_sid
        await self.sio.emit(SystemEvents.PERMISSION_REQUEST, payload, to=target_sid)

    ctx = AgentRequestContext(
            sid=target_sid,
            workspace_id=workspace_id,
            session_id=runtime_session_id,
            request_id=request_id,
            turn_id=gen.turn_id,
            generation_id=gen.generation_id,
            interruption_epoch=gen.interruption_epoch,
            messages=self._with_latest_visual_context(target_sid, [
                {
                    "role": "system",
                    "content": f"这是由 Agent 插件 {plugin_id} 主动触发的消息，请作为桌面角色主动发起交互。",
                },
                {
                    "role": "user",
                    "content": message,
                },
            ]),
            pet_control_context=pet_control_context,
            llm_client=llm_client,
            generation_mgr=generation_mgr,
            tool_registry=self.tool_registry,
            tool_executor=self.tool_executor,
            step_executor=self.step_executor,
            scheduler=self.scheduler,
            trace_store=self.trace_store,
            plugin_manager=self.plugin_manager,
            permission_request_cb=_permission_request_cb,
            permission_scope=f"workspace:{workspace_id}",
        )
    self._bind_ctx_runtime(ctx)
    ctx.extra["plugin_id"] = plugin_id
    ctx.extra["proactive_caller_session_id"] = caller_session_id or None
    ctx.extra["proactive_source"] = source or "plugin"
    ctx.extra["proactive_metadata"] = proactive_metadata
    ctx.extra["db_repo"] = self.runtime_context.db_repo
    ctx.extra["relationship_event_writer"] = self.runtime_context.relationship_event_writer
    ctx.extra["relationship_history"] = self.runtime_context.relationship_history_provider() if self.runtime_context.relationship_history_provider else []
    ctx.extra["relationship_summary"] = self.runtime_context.relationship_summary_provider() if self.runtime_context.relationship_summary_provider else {}

    turn_service = self._semantic_turn_service()
    commit = None
    if turn_service is None:
        pipeline_result = await self.agent_pipeline.run(ctx)
    else:
        commit = await turn_service.execute_context("socket", ctx)
        pipeline_result = commit.result

    final_reply = pipeline_result.reply
    if not self._generation_is_current(gen):
        return {
            "ok": False,
            "plugin_id": plugin_id,
            "session_id": runtime_session_id,
            "request_id": request_id,
            "reason": "generation_replaced",
        }
    gen.tokens = [final_reply]
    generation_mgr.append_history(runtime_session_id, "assistant", final_reply)

    if not self._generation_is_current(gen):
        return {
            "ok": False,
            "plugin_id": plugin_id,
            "session_id": runtime_session_id,
            "request_id": request_id,
            "reason": "generation_replaced",
        }
    if pipeline_result.pet_control:
        avatar_command = self._build_avatar_command(
            pipeline_result.pet_control,
            session_id=runtime_session_id,
            request_id=request_id,
            capability_revision=_as_text((pet_control_context or {}).get("capabilityRevision")) or None,
        )
        await self.sio.emit(PetEvents.CONTROL, {
            "session_id": runtime_session_id,
            "generation_id": gen.generation_id,
            "turn_id": gen.turn_id,
            "request_id": gen.request_id,
            "interruption_epoch": gen.interruption_epoch,
            "version": gen.envelope_version,
            "pet_control": pipeline_result.pet_control,
            **({"avatar_command": avatar_command} if avatar_command else {}),
        }, to=target_sid)
    if not self._generation_is_current(gen):
        return {
            "ok": False,
            "plugin_id": plugin_id,
            "session_id": runtime_session_id,
            "request_id": request_id,
            "reason": "generation_replaced",
        }
    if self.tts_client:
        await self._run_tts_for_generation(runtime_session_id, target_sid)
    if not self._generation_is_current(gen):
        return {
            "ok": False,
            "plugin_id": plugin_id,
            "session_id": runtime_session_id,
            "request_id": request_id,
            "reason": "generation_replaced",
        }
    commit_fields = self._turn_commit_fields(commit, pipeline_result)
    await self.sio.emit(
        AgentEvents.RESULT,
        _agent_result_payload(
            pipeline_result.action_envelope or {},
            runtime_session_id,
            {**_generation_identity(gen), **commit_fields},
        ),
        to=target_sid,
    )
    if not self._generation_is_current(gen):
        return {
            "ok": False,
            "plugin_id": plugin_id,
            "session_id": runtime_session_id,
            "request_id": request_id,
            "reason": "generation_replaced",
        }
    final_payload = _event_payload(LLMFinalData(
        text=final_reply,
        session_id=runtime_session_id,
        generation_id=gen.generation_id,
        turn_id=gen.turn_id,
        request_id=gen.request_id,
        interruption_epoch=gen.interruption_epoch,
        version=gen.envelope_version,
        sequence=0,
        tts_expected=self.tts_client is not None,
    ))
    final_payload.update(commit_fields)
    await self.sio.emit(LLMEvents.FINAL, final_payload, to=target_sid)

    return {
        "ok": True,
        "plugin_id": plugin_id,
        "session_id": runtime_session_id,
        "caller_session_id": caller_session_id or None,
        "request_id": request_id,
        "reply": final_reply,
        "action_envelope": pipeline_result.action_envelope,
        "pet_control": pipeline_result.pet_control,
        "source": source or "plugin",
    }

