"""Socket.IO event handler registration for the desktop runtime."""
from __future__ import annotations

import asyncio
import logging
import time
import uuid

from modules.agent.context import AgentRequestContext
from modules.agent.pipeline import classify_visual_context_request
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
from socket_server_screenshots import register_screenshot_handler
from socket_server_voice import _translate_tts_text, _tts_language_name
from starlette.concurrency import run_in_threadpool

logger = logging.getLogger("socket-server")
JsonDict = dict[str, object]


class SocketHandlerRegistrationMixin:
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

        async def on_agent_chat(sid: str, data: JsonDict) -> None:
            """Agent 对话：走统一 Tool Loop，再返回最终文本与 pet_control。"""
            logger.info("[SIO] agent:chat from %s", sid)

            envelope_version, version_supported = protocol_version_status(data.get("version"))
            if not version_supported:
                await self.sio.emit(SystemEvents.ERROR, {
                    "code": "UNSUPPORTED_PROTOCOL_VERSION",
                    "message": "unsupported socket protocol version",
                    **_request_identity(data, _as_text(data.get("session_id"), sid)),
                    "version": SOCKET_PROTOCOL_VERSION,
                }, to=sid)
                return

            autonomy_mode = _coerce_autonomy_mode(data.get("autonomy_mode"))
            if autonomy_mode == "silent":
                session_id = _as_text(data.get("session_id")).strip() or sid
                request_id = _as_text(data.get("request_id")).strip() or f"agent_{uuid.uuid4().hex[:12]}"
                generation_id = _as_text(data.get("generation_id")).strip()
                turn_id = _as_text(data.get("turn_id")).strip()
                interruption_epoch = max(0, _as_int(data.get("interruption_epoch"), 0))
                requested_workspace_id = _as_text(data.get("workspace_id")) or None
                workspace_id, workspace_allowed = self._resolve_socket_workspace_id(requested_workspace_id)
                resolved_turn_id = turn_id or f"turn:{request_id}"
                if not workspace_allowed:
                    await self.sio.emit(SystemEvents.ERROR, {
                        "code": "workspace_mismatch",
                        "error": "workspace_mismatch",
                        "message": "Socket request workspace does not match the active workspace",
                        "retryable": False,
                        "session_id": session_id,
                        "request_id": request_id,
                        "turn_id": resolved_turn_id,
                        "version": envelope_version,
                    }, to=sid)
                    return
                ctx = AgentRequestContext(
                    sid=sid,
                    session_id=session_id,
                    request_id=request_id,
                    turn_id=resolved_turn_id,
                    generation_id=generation_id or f"generation:{resolved_turn_id}",
                    interruption_epoch=interruption_epoch,
                    workspace_id=workspace_id,
                    messages=_as_messages(data.get("messages")),
                    llm_client=self.llm_client,
                    generation_mgr=self.generation_mgr,
                    tool_registry=self.tool_registry,
                    tool_executor=self.tool_executor,
                    step_executor=self.step_executor,
                    scheduler=self.scheduler,
                    trace_store=self.trace_store,
                    plugin_manager=self.plugin_manager,
                    autonomy_mode=autonomy_mode,
                    permission_scope=f"workspace:{workspace_id}",
                )
                self._bind_ctx_runtime(ctx)
                turn_service = self._active_turn_service()
                if turn_service is None:
                    # Silent requests still create semantic turns. Refuse the
                    # legacy bypass rather than emitting a result that cannot
                    # be replayed or deduplicated by the outbox.
                    await self.sio.emit(SystemEvents.ERROR, {
                        "code": "turn_service_required",
                        "error": "turn_service_required",
                        "message": "TurnService is required for silent semantic turns",
                        "retryable": False,
                        "session_id": session_id,
                        "request_id": request_id,
                        "turn_id": ctx.turn_id,
                        "version": envelope_version,
                    }, to=sid)
                    return
                commit = await turn_service.execute_context("socket", ctx)
                result = commit.result
                if result.action_envelope:
                    await self.sio.emit(
                        AgentEvents.RESULT,
                        _agent_result_payload(result.action_envelope, session_id, {
                            "generation_id": ctx.generation_id,
                            "turn_id": ctx.turn_id,
                            "request_id": request_id,
                            "interruption_epoch": interruption_epoch,
                            "version": envelope_version,
                            **self._turn_commit_fields(commit, result),
                        }),
                        to=sid,
                    )
                await self.sio.emit(LLMEvents.FINAL, _event_payload(LLMFinalData(
                    text="",
                    session_id=session_id,
                    generation_id=ctx.generation_id or generation_id,
                    turn_id=ctx.turn_id or turn_id,
                    request_id=request_id,
                    interruption_epoch=interruption_epoch,
                    version=envelope_version,
                    sequence=0,
                    tts_expected=False,
                )), to=sid)
                return

            request_identity = _request_identity(data, _as_text(data.get("session_id"), sid))
            llm_client = self.llm_client
            generation_mgr = self.generation_mgr
            if llm_client is None or generation_mgr is None:
                await sio.emit(SystemEvents.ERROR, {
                    "code": "AGENT_NOT_READY",
                    "message": "LLM or generation manager not initialized",
                    **request_identity,
                }, to=sid)
                return

            request_temperature = _optional_float(_request_option(data, "temperature"))
            request_top_p = _optional_float(_request_option(data, "top_p"))
            request_top_k = _as_int(_request_option(data, "top_k"), 0) if _request_option(data, "top_k") is not None else None
            request_min_p = _optional_float(_request_option(data, "min_p"))
            request_frequency_penalty = _optional_float(_request_option(data, "frequency_penalty"))
            request_presence_penalty = _optional_float(_request_option(data, "presence_penalty"))
            request_repetition_penalty = _optional_float(_request_option(data, "repetition_penalty"))
            payload = LLMRequestData(
                messages=_as_messages(data.get("messages")),
                session_id=_as_text(data.get("session_id")),
                temperature=request_temperature,
                top_p=request_top_p,
                top_k=request_top_k,
                min_p=request_min_p,
                frequency_penalty=request_frequency_penalty,
                presence_penalty=request_presence_penalty,
                repetition_penalty=request_repetition_penalty,
                max_tokens=_as_int(_request_option(data, "max_tokens"), 8192),
            )
            pet_control_context = _as_json_dict(data.get("pet_control_context")) or None
            request_id = _as_text(data.get("request_id")).strip() or f"agent_{uuid.uuid4().hex[:12]}"
            interruption_epoch = max(0, _as_int(data.get('interruption_epoch'), 0))
            requested_workspace_id = _as_text(data.get("workspace_id")) or None
            workspace_id, workspace_allowed = self._resolve_socket_workspace_id(requested_workspace_id)
            if not workspace_allowed:
                await self.sio.emit(SystemEvents.ERROR, {
                    "code": "WORKSPACE_MISMATCH",
                    "message": "Socket request workspace does not match the active workspace",
                    **request_identity,
                }, to=sid)
                return
            model = _as_text(_request_option(data, "model")) or None
            reasoning_effort = _as_text(_request_option(data, "reasoning_effort")) or None
            mcp_enabled = _optional_bool(_request_option(data, "mcp_enabled"))
            web_search_enabled = _optional_bool(_request_option(data, "web_search_enabled"))
            tts_enabled = _request_tts_enabled(data)
            prompt_profile = _request_prompt_profile(data)
            response_mode = _request_response_mode(data)
            thinking_mode = resolve_thinking_mode(
                reasoning_effort,
                response_mode=response_mode,
                prompt_mode=_prompt_mode(prompt_profile),
                mcp_enabled=mcp_enabled,
                web_search_enabled=web_search_enabled,
                messages=payload.messages,
                model_hint=model or getattr(llm_client, "model", None),
                provider_hint=getattr(llm_client, "provider", None),
            )
            reasoning_effort = resolve_reasoning_effort(
                reasoning_effort,
                response_mode=response_mode,
                prompt_mode=_prompt_mode(prompt_profile),
                mcp_enabled=mcp_enabled,
                web_search_enabled=web_search_enabled,
                messages=payload.messages,
                model_hint=model or getattr(llm_client, "model", None),
                provider_hint=getattr(llm_client, "provider", None),
            )

            session_id = payload.session_id or sid
            generation_id = _as_text(data.get("generation_id")).strip() or None
            turn_id = _as_text(data.get("turn_id")).strip() or None
            gen = generation_mgr.start(
                session_id,
                generation_id=generation_id,
                turn_id=turn_id,
                request_id=request_id,
                interruption_epoch=interruption_epoch,
                envelope_version=envelope_version,
            )
            self._bind_generation_to_sid(sid, gen)

            async def _run_agent_loop_and_tts() -> None:
                async def _permission_request_cb(**payload: object) -> None:
                    request_id = payload.get("request_id")
                    tool_name = payload.get("tool_name")
                    if isinstance(request_id, str) and tool_name:
                        self._permission_request_resolved_map.pop(request_id, None)
                        self._permission_request_tool_map[request_id] = str(tool_name)
                        self._permission_request_scope_map[request_id] = str(
                            payload.get("permission_scope") or f"workspace:{workspace_id}"
                        )
                        self._permission_request_sid_map[request_id] = sid
                    await self.sio.emit(SystemEvents.PERMISSION_REQUEST, payload, to=sid)

                original_messages = list(payload.messages)
                user_text = ''
                for item in reversed(original_messages):
                    if item.get('role') == 'user':
                        user_text = str(item.get('content') or '')
                        break
                take_speculative = getattr(self.agent_pipeline, "take_speculative_context_prefetch", None)
                voice_prefetch = None
                if callable(take_speculative):
                    voice_prefetch = take_speculative(
                        cache_key=sid,
                        final_query=user_text,
                        workspace_id=workspace_id,
                    )
                visual_decision = classify_visual_context_request(user_text)
                final_visual_request = (
                    isinstance(voice_prefetch, dict)
                    and voice_prefetch.get("visual_requested") is True
                ) or visual_decision.requested
                captured_frame_id: str | None = None
                visual_identity = {
                    "workspace_id": _as_text(workspace_id, self._active_workspace_id()),
                    "session_id": session_id,
                    "turn_id": gen.turn_id,
                    "request_id": request_id,
                    "generation_id": gen.generation_id,
                    "interruption_epoch": gen.interruption_epoch,
                }
                if final_visual_request:
                    perception_context = AgentRequestContext(
                        sid=sid,
                        workspace_id=_as_text(workspace_id, self._active_workspace_id()),
                        session_id=session_id,
                        request_id=request_id,
                        turn_id=gen.turn_id,
                        generation_id=gen.generation_id,
                        interruption_epoch=gen.interruption_epoch,
                        messages=[],
                        extra={
                            "turn_id": gen.turn_id,
                            "generation_id": gen.generation_id,
                            "interruption_epoch": gen.interruption_epoch,
                        },
                    )
                    turn_service = self._active_turn_service()
                    if turn_service is not None:
                        try:
                            consent = self.perception_consent_authority.issue(
                                workspace_id=perception_context.workspace_id or "",
                                sid=sid,
                                session_id=session_id,
                                turn_id=_as_text(perception_context.extra.get("turn_id")),
                                request_id=request_id,
                                generation_id=_as_text(perception_context.extra.get("generation_id")),
                                interruption_epoch=gen.interruption_epoch,
                                capability="screenshot",
                            )
                            evidence = await turn_service.collect_socket_screenshot(
                                perception_context,
                                consent=consent,
                            )
                            captured_frame_id = _as_text(evidence.evidence_id) or None
                        except Exception as exc:
                            logger.warning("Authorized visual perception failed closed: %s", exc)
                    else:
                        logger.warning("Authorized visual perception unavailable: TurnService is not active")
                if isinstance(voice_prefetch, dict):
                    messages = await self._with_ready_visual_context(
                        sid,
                        original_messages,
                        model=model,
                        force_analysis=True,
                        expected_frame_id=captured_frame_id,
                        expected_identity=visual_identity,
                    ) if final_visual_request and captured_frame_id is not None else list(original_messages)
                else:
                    messages = await self._with_ready_visual_context(
                        sid,
                        original_messages,
                        model=model,
                        force_analysis=final_visual_request,
                        expected_frame_id=captured_frame_id,
                        expected_identity=visual_identity,
                    ) if final_visual_request and captured_frame_id is not None else list(original_messages)
                messages, visual_prompt_block = self._extract_visual_prompt_block(messages)
                ctx = AgentRequestContext(
                    sid=sid,
                    session_id=session_id,
                    messages=messages,
                    workspace_id=workspace_id,
                    request_id=request_id,
                    turn_id=gen.turn_id,
                    generation_id=gen.generation_id,
                    interruption_epoch=gen.interruption_epoch,
                    temperature=payload.temperature,
                    top_p=payload.top_p,
                    top_k=payload.top_k,
                    min_p=payload.min_p,
                    frequency_penalty=payload.frequency_penalty,
                    presence_penalty=payload.presence_penalty,
                    repetition_penalty=payload.repetition_penalty,
                    max_tokens=payload.max_tokens,
                    model=model,
                    reasoning_effort=reasoning_effort,
                    thinking_mode=thinking_mode,
                    response_mode=response_mode,
                    mcp_enabled=mcp_enabled,
                    web_search_enabled=web_search_enabled,
                    prompt_profile=prompt_profile,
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
                    autonomy_mode=autonomy_mode,
                )
                include_visual = final_visual_request and captured_frame_id is not None
                self._bind_ctx_runtime(
                    ctx,
                    include_visual=include_visual,
                    expected_visual_frame_id=captured_frame_id,
                )
                ctx.extra["visual_context_requested"] = final_visual_request
                ctx.extra["visual_context_confidence"] = (
                    voice_prefetch.get("visual_confidence")
                    if isinstance(voice_prefetch, dict)
                    else visual_decision.confidence
                )
                ctx.extra["visual_context_reason"] = (
                    voice_prefetch.get("visual_reason")
                    if isinstance(voice_prefetch, dict)
                    else visual_decision.reason
                )
                ctx.extra["visual_confirmation_required"] = (
                    voice_prefetch.get("visual_confirmation_required") is True
                    if isinstance(voice_prefetch, dict)
                    else visual_decision.confirmation_required
                )
                if visual_prompt_block is not None:
                    ctx.extra["additional_prompt_blocks"] = [visual_prompt_block]
                if isinstance(voice_prefetch, dict):
                    ctx.extra["voice_context_prefetch_hit"] = True
                    ctx.extra["prefetched_tool_candidates"] = list(voice_prefetch.get("tool_candidates") or [])
                    ctx.extra["prefetched_visual_frame_id"] = voice_prefetch.get("visual_frame_id")
                    ctx.extra["partial_asr_match"] = voice_prefetch.get("partial_match") is True

                tts_queue: asyncio.Queue[str | None] | None = None
                tts_worker: asyncio.Task[None] | None = None
                tts_client = self.tts_client if tts_enabled else None
                sentence_buffer = StreamingSentenceBuffer() if tts_client is not None else None

                class _StreamingTTSAdapter:
                    async def send_json(self, msg: JsonDict) -> None:
                        if not self_server._generation_is_current(gen):
                            return
                        msg.setdefault("version", gen.envelope_version)
                        msg.setdefault("generation_id", gen.generation_id)
                        msg.setdefault("turn_id", gen.turn_id)
                        msg.setdefault("request_id", gen.request_id)
                        msg.setdefault("interruption_epoch", gen.interruption_epoch)
                        await self_server._forward_tts_message(sid, session_id, msg)

                async def _run_streaming_tts(queue: asyncio.Queue[str | None], client: TTSClient) -> None:
                    adapter = _StreamingTTSAdapter()
                    sequence = 0
                    while True:
                        source_text = await queue.get()
                        if source_text is None:
                            if sequence > 0 and self_server._generation_is_current(gen):
                                await client.complete_stream(adapter, gen, sequence)
                            return
                        target_language = "目标语言"
                        try:
                            target_language = _tts_language_name(client)
                            translated_text = await _translate_tts_text(
                                self_server.llm_client,
                                source_text,
                                target_language=target_language,
                                model=model,
                            )
                        except asyncio.CancelledError:
                            raise
                        except Exception as exc:  # noqa: BLE001 - provider translation boundary
                            logger.warning(
                                "[%s/%s] TTS translation failed: %s",
                                session_id,
                                gen.generation_id,
                                exc,
                            )
                            await self_server.sio.emit(SystemEvents.ERROR, {
                                "code": "TTS_TRANSLATION_ERROR",
                                "message": f"{target_language} TTS 翻译失败，本轮语音已停止。",
                                "session_id": session_id,
                                **_generation_identity(gen),
                            }, to=sid)
                            return
                        if not self_server._generation_is_current(gen):
                            return
                        if hasattr(gen, "mark"):
                            gen.mark("llm_first_sentence")
                        generated = await client.synthesize_stream_segment(
                            adapter, gen, translated_text, sequence,
                        )
                        if not generated:
                            return
                        sequence += 1

                async def _enqueue_tts_item(item: str | None) -> None:
                    if tts_queue is None or tts_worker is None or tts_worker.done():
                        return
                    put_task = asyncio.create_task(tts_queue.put(item))
                    done, _ = await asyncio.wait(
                        (put_task, tts_worker),
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if tts_worker in done and not put_task.done():
                        put_task.cancel()
                        await asyncio.gather(put_task, return_exceptions=True)
                    elif put_task in done:
                        put_task.result()

                self_server = self
                if tts_client is not None:
                    tts_queue = asyncio.Queue(maxsize=2)
                    tts_worker = asyncio.create_task(
                        _run_streaming_tts(tts_queue, tts_client),
                        name=f"tts-stream-sio-{gen.generation_id}",
                    )
                    gen.tts_task = tts_worker
                tts_stream_closed = False
                persisted_assistant_message_id: int | None = None
                llm_sequence = 0
                terminal_replayed = False

                class _AgentStreamingAdapter:
                    async def send_json(self, msg: JsonDict) -> None:
                        nonlocal terminal_replayed, tts_stream_closed, llm_sequence
                        if not self_server._generation_is_current(gen):
                            return
                        msg_type = msg.get("type")
                        if msg_type == "token":
                            token = _as_text(msg.get("content"))
                            if token:
                                await self_server.sio.emit(LLMEvents.DELTA, _event_payload(LLMDeltaData(
                                    token=token,
                                    index=llm_sequence,
                                    session_id=session_id,
                                    generation_id=gen.generation_id,
                                    turn_id=gen.turn_id,
                                    request_id=gen.request_id,
                                    interruption_epoch=gen.interruption_epoch,
                                    version=gen.envelope_version,
                                    sequence=llm_sequence,
                                )), to=sid)
                                llm_sequence += 1
                                if sentence_buffer is not None and tts_queue is not None:
                                    for segment in sentence_buffer.feed(token):
                                        await _enqueue_tts_item(segment)
                        elif msg_type == "done":
                            terminal_replayed = bool(msg.get("replayed"))
                            if tts_queue is not None:
                                if gen.full_text.strip():
                                    if sentence_buffer is not None:
                                        for segment in sentence_buffer.flush():
                                            await _enqueue_tts_item(segment)
                                    await _enqueue_tts_item(None)
                                    tts_stream_closed = True
                                else:
                                    if tts_worker is not None and not tts_worker.done():
                                        tts_worker.cancel()
                                    tts_stream_closed = True
                                    await self_server._emit_empty_llm_response(sid, session_id, gen)
                        elif msg_type == "pet_control":
                            avatar_command = self_server._build_avatar_command(
                                msg.get("pet_control", {}),
                                session_id=session_id,
                                request_id=request_id,
                                capability_revision=_as_text((pet_control_context or {}).get("capabilityRevision")) or None,
                            )
                            await self_server.sio.emit(PetEvents.CONTROL, {
                                "session_id": session_id,
                                "generation_id": gen.generation_id,
                                "turn_id": gen.turn_id,
                                "request_id": gen.request_id,
                                "interruption_epoch": gen.interruption_epoch,
                                "version": gen.envelope_version,
                                "pet_control": msg.get("pet_control", {}),
                                **({"avatar_command": avatar_command} if avatar_command else {}),
                            }, to=sid)
                        elif msg_type == "error":
                            if tts_worker is not None and not tts_worker.done():
                                tts_worker.cancel()
                            await self_server.sio.emit(SystemEvents.ERROR, {
                                "code": "LLM_ERROR",
                                "message": msg.get("error", "LLM error"),
                                "session_id": session_id,
                                **_generation_identity(gen),
                            }, to=sid)

                try:
                    turn_service = self._semantic_turn_service()
                    commit = None
                    if turn_service is None:
                        relationship_writer = self.runtime_context.relationship_event_writer
                        if relationship_writer:
                            logger.warning(
                                "Using legacy socket voice pipeline for request_id=%s; "
                                "migrate to TurnService to retain outbox/idempotency guarantees.",
                                request_id,
                            )
                            event = build_user_signal_event(
                                user_text,
                                workspace_id=workspace_id,
                                turn_id=gen.turn_id,
                            )
                            if event:
                                relationship_writer(event)
                        pipeline_result = await self.agent_pipeline.run_streaming(ctx, _AgentStreamingAdapter(), gen)
                    else:
                        commit = await turn_service.execute_streaming_context(
                            "voice", ctx, _AgentStreamingAdapter(), gen,
                        )
                        pipeline_result = commit.result
                except Exception:
                    if tts_worker is not None and not tts_worker.done():
                        tts_worker.cancel()
                        try:
                            await tts_worker
                        except asyncio.CancelledError:
                            pass
                    raise
                if not self._generation_is_current(gen):
                    return
                try:
                    if turn_service is not None:
                        message_ids = await run_in_threadpool(self._resolve_turn_message_ids, ctx)
                    elif terminal_replayed:
                        message_ids = {"user_message_id": None, "assistant_message_id": None}
                    else:
                        message_ids = await run_in_threadpool(
                            self._persist_chat_exchange,
                            session_id=session_id,
                            workspace_id=workspace_id,
                            messages=original_messages,
                            assistant_text=pipeline_result.reply,
                            model=model,
                            turn_id=ctx.turn_id,
                        )
                except Exception:
                    if tts_worker is not None and not tts_worker.done():
                        tts_worker.cancel()
                        try:
                            await tts_worker
                        except asyncio.CancelledError:
                            pass
                    raise
                persisted_assistant_message_id = message_ids["assistant_message_id"]
                if tts_queue is not None and not tts_stream_closed:
                    await _enqueue_tts_item(None)
                if pipeline_result.action_envelope:
                    await run_in_threadpool(
                        self_server._persist_message_metadata,
                        persisted_assistant_message_id,
                        pipeline_result.action_envelope,
                    )
                if not self._generation_is_current(gen):
                    return
                await self.sio.emit(
                    AgentEvents.RESULT,
                    _agent_result_payload(
                        pipeline_result.action_envelope or {},
                        session_id,
                        {**_generation_identity(gen), **self._turn_commit_fields(commit, pipeline_result)},
                    ),
                    to=sid,
                )
                if not self._generation_is_current(gen):
                    return
                final_payload = _event_payload(LLMFinalData(
                    text=pipeline_result.reply,
                    session_id=session_id,
                    user_message_id=message_ids["user_message_id"],
                    assistant_message_id=message_ids["assistant_message_id"],
                    generation_id=gen.generation_id,
                    turn_id=gen.turn_id,
                    request_id=gen.request_id,
                    interruption_epoch=gen.interruption_epoch,
                    version=gen.envelope_version,
                    sequence=llm_sequence,
                    tts_expected=tts_client is not None,
                ))
                final_payload.update(self._turn_commit_fields(commit, pipeline_result))
                await self.sio.emit(LLMEvents.FINAL, final_payload, to=sid)
                if hasattr(gen, "latency_snapshot"):
                    await self._emit_latency(sid, gen.latency_snapshot())
                if tts_worker is not None:
                    try:
                        await tts_worker
                    except asyncio.CancelledError:
                        pass

            gen.llm_task = asyncio.create_task(
                _run_agent_loop_and_tts(),
                name=f"agent-llm-sio-{gen.generation_id}",
            )
            self._attach_chat_task_error_handler(
                gen.llm_task,
                sid=sid,
                session_id=session_id,
                generation=gen,
            )
        self.sio.on(AgentEvents.CHAT, handler=on_agent_chat)
