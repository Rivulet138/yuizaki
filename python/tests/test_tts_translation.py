from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
import socket_server as socket_module
import socket_server_handlers as socket_handlers_module
from modules.agent.context import AgentPipelineResult
from modules.core.state import GenerationManager
from socket_events import SystemEvents
from socket_server_voice import _translate_tts_text_to_japanese


class _TranslationClient:
    def __init__(self, reply: str) -> None:
        self.reply = reply
        self.calls: list[dict[str, object]] = []

    async def complete_chat(self, messages, **options):
        self.calls.append({"messages": messages, **options})
        return {"reply": self.reply}


@pytest.mark.asyncio
async def test_tts_translation_translates_full_reply_once_and_uses_selected_model() -> None:
    client = _TranslationClient("こんにちは。今日は元気ですか？")

    translated = await _translate_tts_text_to_japanese(
        client, "你好。今天怎么样？", model="selected-model"
    )

    assert translated == "こんにちは。今日は元気ですか？"
    assert len(client.calls) == 1
    assert client.calls[0]["model"] == "selected-model"
    assert client.calls[0]["temperature"] == 0.1
    assert client.calls[0]["messages"][1]["content"] == "你好。今天怎么样？"


@pytest.mark.asyncio
async def test_tts_translation_fails_closed_when_translation_is_empty() -> None:
    with pytest.raises(RuntimeError, match="returned empty text"):
        await _translate_tts_text_to_japanese(_TranslationClient("  "), "需要朗读的内容")


@pytest.mark.asyncio
async def test_tts_translation_requires_the_configured_llm() -> None:
    with pytest.raises(RuntimeError, match="LLM client is unavailable"):
        await _translate_tts_text_to_japanese(None, "需要朗读的内容")


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["language_error", "translation_error", "success", "stale", "rejected", "cancelled"])
async def test_streaming_tts_reports_language_lookup_failure(
    monkeypatch: pytest.MonkeyPatch, scenario: str,
) -> None:
    class FakeSio:
        def __init__(self):
            self.handlers = {}
            self.events = []

        def event(self, handler):
            self.handlers[handler.__name__] = handler
            return handler

        def on(self, event, *, handler):
            self.handlers[event] = handler

        async def emit(self, event, payload, **options):
            self.events.append((event, payload, options))

    server = socket_module.DesktopPetSocketServer.__new__(socket_module.DesktopPetSocketServer)
    server.sio = FakeSio()
    server.generation_mgr = GenerationManager()
    server.llm_client = object()
    server.agent_pipeline = object()
    server.runtime_context = socket_module.SocketRuntimeContext()
    server._voice_prepared_sessions = set()
    server._sid_generation_sessions = {}
    for attribute in (
        "tool_registry", "tool_executor", "step_executor", "scheduler", "trace_store", "plugin_manager",
    ):
        setattr(server, attribute, None)

    server._resolve_socket_workspace_id = lambda value: ("workspace", True)
    server._bind_ctx_runtime = lambda *args, **kwargs: None
    server._attach_chat_task_error_handler = lambda *args, **kwargs: None
    server._resolve_turn_message_ids = lambda context: {"user_message_id": None, "assistant_message_id": None}
    server._turn_commit_fields = lambda *args, **kwargs: {}

    async def ignore_latency(*args, **kwargs):
        pass

    server._emit_latency = ignore_latency

    def fail_status_snapshot():
        raise RuntimeError("status failed")

    import socket_server_agent_chat as agent_chat

    segments = []
    completions = []

    async def translate(client, text, **options):
        assert client is server.llm_client
        assert options == {"target_language": "Japanese", "model": "selected-model"}
        if scenario == "translation_error":
            raise RuntimeError("translation failed")
        if scenario == "cancelled":
            raise asyncio.CancelledError
        if scenario == "stale":
            server._generation_is_current = lambda generation: False
        return f"translated {text}"

    async def synthesize(adapter, generation, text, sequence, *, voice):
        segments.append((text, sequence))
        await adapter.send_json({"type": "tts_audio", "audio_url": "audio", "is_final": False})
        return scenario != "rejected"

    async def complete(adapter, generation, sequence):
        completions.append(sequence)
        await adapter.send_json({"type": "tts_complete"})

    monkeypatch.setattr(agent_chat, "_translate_tts_text", translate)
    monkeypatch.setattr("socket_server_tts._tts_language_name", lambda client, voice: (
        fail_status_snapshot() if scenario == "language_error" else "Japanese"
    ))
    server.tts_client = SimpleNamespace(synthesize_stream_segment=synthesize, complete_stream=complete)

    async def execute_streaming_context(mode, context, adapter, generation):
        generation.tokens.append("Hello.")
        await adapter.send_json({"type": "token", "content": "Hello."})
        await adapter.send_json({"type": "done"})
        return SimpleNamespace(result=AgentPipelineResult(reply="Hello."))

    server._semantic_turn_service = lambda: SimpleNamespace(execute_streaming_context=execute_streaming_context)
    for composition_name in (
        "system_composition", "chat_composition", "tool_composition", "voice_composition", "memory_composition",
    ):
        monkeypatch.setattr(getattr(socket_handlers_module, composition_name), "register", lambda *args, **kwargs: None)

    server._register_handlers()
    await server.sio.handlers["agent:chat"]("sid", {
        "messages": [{"role": "user", "content": "Hello"}],
        "session_id": "session",
        "request_id": "request",
        "tts_enabled": True,
        "model": "selected-model",
    })

    generation = server.generation_mgr.get("session")
    assert generation is not None
    assert generation.llm_task is not None
    if scenario == "cancelled":
        await asyncio.wait_for(generation.llm_task, timeout=2)
        assert generation.tts_task.cancelled()
        assert segments == completions == []
        return
    await asyncio.wait_for(generation.llm_task, timeout=2)
    assert segments == ([("translated Hello.", 0)] if scenario in {"success", "rejected"} else [])
    assert completions == ([1] if scenario == "success" else [])
    errors = [
        (payload, options)
        for event, payload, options in server.sio.events
        if event == SystemEvents.ERROR and payload.get("code") == "TTS_TRANSLATION_ERROR"
    ]
    if scenario not in {"language_error", "translation_error"}:
        assert errors == []
        return
    assert len(errors) == 1
    payload, options = errors[0]
    assert options["to"] == "sid"
    assert payload["session_id"] == "session"
    assert payload["generation_id"] == generation.generation_id
    assert payload["request_id"] == "request"
    assert payload["turn_id"] == generation.turn_id
    assert payload["interruption_epoch"] == generation.interruption_epoch
