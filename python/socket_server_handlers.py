"""Socket.IO event handler registration for the desktop runtime."""
from __future__ import annotations

import asyncio
import logging
import time
import uuid

from modules.agent.context import AgentRequestContext
from modules.system.memory_write_pipeline import build_user_signal_event
from modules.tts.synthesizer import StreamingSentenceBuffer, TTSClient
from modules.agent.response_profile import resolve_reasoning_effort, resolve_thinking_mode
from socket_compositions import chat as chat_composition
from socket_compositions import memory as memory_composition
from socket_compositions import system as system_composition
from socket_compositions import tool as tool_composition
from socket_compositions import voice as voice_composition
from socket_events import (
    SOCKET_PROTOCOL_VERSION, AgentEvents, AudioEvents, LLMDeltaData, LLMEvents,
    LLMFinalData, LLMRequestData, PetEvents, SystemEvents, protocol_version_status,
)
from socket_handlers.audio import build_audio_chunk_handler
from socket_handlers.llm import LLMRequestSupport
from socket_server_payloads import (
    _agent_result_payload, _as_int, _as_json_dict, _as_messages, _as_text,
    _coerce_autonomy_mode, _event_payload, _generation_identity, _optional_bool,
    _optional_float, _prompt_mode, _request_identity, _request_option,
    _request_prompt_profile, _request_response_mode, _request_tts_enabled,
)
from socket_server_security import _socket_auth_allowed
from socket_server_agent_chat import register_agent_chat_handler
from socket_server_screenshots import register_screenshot_handler
from socket_server_voice import _translate_tts_text, _tts_language_name
from starlette.concurrency import run_in_threadpool

logger = logging.getLogger("socket-server")
JsonDict = dict[str, object]


class SocketHandlerRegistrationMixin:
    def _cancel_direct_tool_calls(self, sid: str, request_id: str | None = None) -> bool:
        cancelled = False
        for tool_sid, tool_request_id, signal in self._tool_cancellation_signals.values():
            if tool_sid != sid or (request_id and tool_request_id != request_id):
                continue
            signal.set()
            cancelled = True
        return cancelled

    def _clear_permission_requests(self, sid: str) -> None:
        request_ids = [
            request_id
            for request_id, request_sid in self._permission_request_sid_map.items()
            if request_sid == sid
        ]
        cancel_pending = getattr(self.policy_engine, "cancel_pending", None)
        for request_id in request_ids:
            if callable(cancel_pending):
                cancel_pending(request_id)
            self._permission_request_sid_map.pop(request_id, None)
            self._permission_request_tool_map.pop(request_id, None)
            self._permission_request_scope_map.pop(request_id, None)
        for request_id, (request_sid, _ack) in list(self._permission_request_resolved_map.items()):
            if request_sid == sid:
                self._permission_request_resolved_map.pop(request_id, None)

    def _register_handlers(self):
        sio = self.sio

        @sio.event  # pyright: ignore[reportArgumentType] - Socket.IO connect handlers may return False to reject clients.
        async def connect(sid: str, _environ: JsonDict, auth: object | None = None):
            if not _socket_auth_allowed(auth, self.backend_api_token, _environ):
                logger.warning("[SIO] Rejected unauthorized client: %s", sid)
                return False

            logger.info("[SIO] Client connected: %s", sid)
            self.sessions[sid] = {
                "id": sid,
                "connected_at": time.time(),
                "audio_buffer": bytearray(),
            }
            self._schedule_socket_tool_bridge_refresh()

        @sio.event
        async def disconnect(sid: str) -> None:
            logger.info("[SIO] Client disconnected: %s", sid)
            _ = self.sessions.pop(sid, None)
            self._clear_permission_requests(sid)
            self._cancel_direct_tool_calls(sid)
            if self.generation_mgr is not None:
                for session_id in self._sid_generation_sessions.pop(sid, set()):
                    self.generation_mgr.interrupt(session_id)
            self._clear_visual_context(sid)
            self._voice_prepared_sessions.discard(sid)
            if self.asr_manager is not None:
                self.asr_manager.cleanup(sid)
            self.agent_pipeline.cancel_retrieval_prefetch(sid)
            cancel_speculative = getattr(self.agent_pipeline, "cancel_speculative_context_prefetch", None)
            if callable(cancel_speculative):
                cancel_speculative(sid)

        system_composition.register(self)

        # ─── 音频 / ASR ────────────────────────

        on_audio_chunk = build_audio_chunk_handler(
            sio=self.sio,
            asr_manager_provider=lambda: self.asr_manager,
            generation_manager_provider=lambda: self.generation_mgr,
            agent_pipeline_provider=lambda: self.agent_pipeline,
            tool_registry_provider=lambda: self.tool_registry,
            active_workspace_id=self._active_workspace_id,
            latest_visual_frame_for_sid=self._latest_visual_frame_for_sid,
            voice_prepared_sessions=self._voice_prepared_sessions,
            schedule_voice_turn_preparation=self._schedule_voice_turn_preparation,
            emit_latency=self._emit_latency,
            logger=logger,
        )
        self.sio.on(AudioEvents.CHUNK, handler=on_audio_chunk)

        # ─── LLM ───────────────────────────────

        chat_composition.register(
            self,
            support=LLMRequestSupport(
                request_identity=_request_identity,
                as_text=_as_text,
                as_int=_as_int,
                as_json_dict=_as_json_dict,
                as_messages=_as_messages,
                optional_float=_optional_float,
                optional_bool=_optional_bool,
                request_option=_request_option,
                request_tts_enabled=_request_tts_enabled,
                request_prompt_profile=_request_prompt_profile,
                request_response_mode=_request_response_mode,
                prompt_mode=_prompt_mode,
                event_payload=_event_payload,
                generation_identity=_generation_identity,
                agent_result_payload=_agent_result_payload,
            ),
        )

        # ─── 工具调用 ──────────────────────────

        tool_composition.register(self)

        # ─── SVC ────────────────────────────────

        voice_composition.register(self)

        # ─── Pet 状态 ──────────────────────────

        register_screenshot_handler(self)

        async def on_pet_state(sid: str, data: JsonDict) -> None:
            """接收桌宠状态更新 → 广播给所有客户端"""
            await self.sio.emit(PetEvents.STATE, data, skip_sid=sid)
        self.sio.on(PetEvents.STATE, handler=on_pet_state)

        # ─── RAG / 记忆 ────────────────────────
        # Register memory handlers after the transport has its shared runtime
        # dependencies; the composition keeps retrieval out of socket parsing.

        memory_composition.register(self)

        # ─── 规则驱动 Agent 对话 ─────────────────

        register_agent_chat_handler(self)
