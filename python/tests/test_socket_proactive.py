from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
import socket_server as socket_module
from modules.agent.context import AgentPipelineResult
from modules.core.state import GenerationManager
from socket_events import AgentEvents, LLMEvents, PetEvents, SystemEvents, TTSEvents


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["legacy", "committed", "replaced", "translation_error"])
async def test_plugin_proactive_dispatch_through_server(scenario: str) -> None:
    events = []
    contexts = []
    translations = []
    spoken = []
    voice_workspaces = []

    async def emit(event, payload, **options):
        events.append((event, payload, options))

    async def complete_chat(messages, **options):
        translations.append(messages)
        if scenario == "translation_error":
            raise RuntimeError("translation failed")
        return {"reply": "こんにちは。"}

    async def synthesize(adapter, generation, *, voice):
        assert voice is not None and voice.lang == "ja"
        spoken.append(generation.full_text)
        await adapter.send_json({"type": "tts_audio", "audio_url": "audio", "is_final": True})

    def get_workspace_companion(workspace_id):
        voice_workspaces.append(workspace_id)
        return {"voice_profile": {"lang": "ja"}}

    server = socket_module.DesktopPetSocketServer.__new__(socket_module.DesktopPetSocketServer)
    server.sio = SimpleNamespace(emit=emit)
    server.sessions = {"sid": object()}
    server.generation_mgr = GenerationManager()
    server.llm_client = SimpleNamespace(complete_chat=complete_chat)
    server.tts_client = SimpleNamespace(synthesize=synthesize)
    server.runtime_context = socket_module.SocketRuntimeContext(
        db_repo=SimpleNamespace(get_workspace_companion=get_workspace_companion),
        active_workspace_provider=lambda: "workspace",
        relationship_history_provider=lambda: [{"event": "hello"}],
        relationship_summary_provider=lambda: {"summary": "familiar"},
    )
    server._sid_generation_sessions = {}
    server._permission_request_resolved_map = {"permission": True}
    server._permission_request_tool_map = {}
    server._permission_request_scope_map = {}
    server._permission_request_sid_map = {}
    server._avatar_command_builder = socket_module.SocketAvatarCommandBuilder()
    server._bind_ctx_runtime = lambda context: None
    server._with_latest_visual_context = lambda sid, messages: messages
    for attribute in (
        "tool_registry", "tool_executor", "step_executor", "scheduler", "trace_store", "plugin_manager",
    ):
        setattr(server, attribute, None)

    pipeline_result = AgentPipelineResult(
        reply="Hello.", pet_control={"expression": "happy"}, action_envelope={"reply": "Hello."},
    )

    async def run(context):
        contexts.append(context)
        await context.permission_request_cb(request_id="permission", tool_name="test_tool")
        if scenario == "replaced":
            server.generation_mgr.start(context.session_id)
        return pipeline_result

    async def execute_context(mode, context):
        assert mode == "socket"
        return SimpleNamespace(result=await run(context), idempotency_key="commit-key")

    server.agent_pipeline = SimpleNamespace(run=run)
    server._semantic_turn_service = lambda: (
        SimpleNamespace(execute_context=execute_context) if scenario == "committed" else None
    )
    result = await server._dispatch_plugin_proactive_message(
        plugin_id="reminder", message="Say hello", session_id=" caller ", sid="sid",
        pet_control_context={"capabilityRevision": "revision"}, source="timer",
        metadata={"workspaceId": "workspace"},
    )

    assert len(contexts) == 1
    context = contexts[0]
    session_id = context.session_id
    assert session_id.startswith("plugin:")
    assert session_id != "caller"
    assert context.workspace_id == "workspace"
    assert context.sid == "sid"
    assert context.llm_client is server.llm_client
    assert context.generation_mgr is server.generation_mgr
    assert context.messages[-1] == {"role": "user", "content": "Say hello"}
    assert context.permission_scope == "workspace:workspace"
    assert context.extra["plugin_id"] == "reminder"
    assert context.extra["proactive_caller_session_id"] == "caller"
    assert context.extra["proactive_source"] == "timer"
    assert context.extra["proactive_metadata"] == {"workspaceId": "workspace"}
    assert context.extra["relationship_history"] == [{"event": "hello"}]
    assert context.extra["relationship_summary"] == {"summary": "familiar"}
    assert server._sid_generation_sessions == {"sid": {session_id}}
    assert server._permission_request_resolved_map == {}
    assert server._permission_request_tool_map == {"permission": "test_tool"}
    assert server._permission_request_scope_map == {"permission": "workspace:workspace"}
    assert server._permission_request_sid_map == {"permission": "sid"}
    assert events[0][0] == SystemEvents.PERMISSION_REQUEST

    generation = server.generation_mgr.get(session_id)
    assert generation is not None
    if scenario == "replaced":
        assert result["ok"] is False
        assert result["reason"] == "generation_replaced"
        assert server.generation_mgr.get_history_snapshot(session_id) == []
        assert [event for event, _, _ in events] == [SystemEvents.PERMISSION_REQUEST]
        assert translations == spoken == []
        return

    assert generation.tts_task is not None
    await asyncio.wait_for(generation.tts_task, timeout=2)
    assert result == {
        "ok": True, "plugin_id": "reminder", "session_id": session_id,
        "caller_session_id": "caller", "request_id": context.request_id,
        "reply": "Hello.", "action_envelope": pipeline_result.action_envelope,
        "pet_control": pipeline_result.pet_control, "source": "timer",
    }
    assert generation.full_text == "Hello."
    assert server.generation_mgr.get_history_snapshot(session_id) == [
        {"role": "assistant", "content": "Hello."},
    ]
    assert len(translations) == 1
    assert voice_workspaces == ["workspace"]
    assert translations[0][-1]["content"] == "Hello."
    assert spoken == ([] if scenario == "translation_error" else ["こんにちは。"])
    assert [event for event, _, _ in events] == [
        SystemEvents.PERMISSION_REQUEST, PetEvents.CONTROL, AgentEvents.RESULT, LLMEvents.FINAL,
        SystemEvents.ERROR if scenario == "translation_error" else TTSEvents.DONE,
    ]
    for event, payload, options in events:
        assert options == {"to": "sid"}
        if event == SystemEvents.PERMISSION_REQUEST:
            continue
        assert payload["session_id"] == session_id
        assert payload["generation_id"] == generation.generation_id
        assert payload["request_id"] == context.request_id
        assert payload["turn_id"] == generation.turn_id
        assert payload["interruption_epoch"] == generation.interruption_epoch
        if event in {AgentEvents.RESULT, LLMEvents.FINAL}:
            assert payload["turn_stage"] == ("committed" if scenario == "committed" else "legacy")
            if scenario == "committed":
                assert payload["idempotency_key"] == "commit-key"
        if event == LLMEvents.FINAL:
            assert payload["text"] == "Hello."
            assert payload["tts_expected"] is True
        if event == SystemEvents.ERROR:
            assert payload["code"] == "TTS_TRANSLATION_ERROR"
