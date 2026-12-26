# pyright: reportUnusedFunction=false

"""Socket.IO transport and event composition for the desktop runtime.

The server owns event validation and transport projections.  Semantic turn
identity, persistence and recovery are delegated to TurnService; legacy
handlers remain only behind an explicit compatibility flag.
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from importlib import import_module
from typing import Any, Protocol, TypeVar, cast, overload

from modules.agent import (
    AgentRuntime,
    AuthorizedHostPerceptionProvider,
    CallableHostPerceptionCollector,
    PerceptionConsentAuthority,
    PerceptionProviderRegistry,
    PerceptionProviderSpec,
    PerceptionRequest,
    authorized_host_spec,
    create_agent_runtime,
    fetch_plugin_snapshot,
    register_plugin_tools,
)
from modules.agent.agent_trace_store import AgentTraceStore
from modules.agent.companion_events import CompanionJobEventLog
from modules.agent.context import (
    AgentPipelineResult,
    AgentRequestContext,
)
from modules.agent.electron_perception import ElectronPerceptionCollector
from modules.agent.mcp_manager import MCPManager
from modules.agent.pipeline import AgentPipeline
from modules.agent.policy_engine import PolicyEngine
from modules.agent.schedule_store import ScheduledTask, ScheduleStore
from modules.agent.scheduler import AgentScheduler
from modules.agent.step_executor import StepExecutor
from modules.agent.tool_executor import ToolExecutor
from modules.agent.tool_registry import ToolRegistry
from modules.agent.turn_service import TurnIdentityConflictError
from modules.agent_plugins.manager import PluginManager
from modules.asr.transcriber import ASRManager
from modules.core.state import GenerationManager
from modules.llm.client import LLMClient
from modules.ocr.recognizer import OCRClient
from modules.svc.converter import SVCClient
from modules.system.experience_metrics import ExperienceMetricsStore
from socket_server_avatar import SocketAvatarCommandBuilder
from socket_server_security import _parse_socket_allowed_origins
from socket_server_schedule import build_schedule_context
from socket_server_voice import schedule_voice_turn_preparation
from socket_server_desktop_actions import (
    desktop_action_status, disable_desktop_actions, discover_desktop_actions, enable_desktop_actions,
    emergency_stop_desktop_actions, grant_desktop_app, heartbeat_desktop_actions, rearm_desktop_actions,
)
from socket_server_persistence import ChatPersistenceError
from socket_server_payloads import (
    _agent_result_payload, _as_int, _as_text, _event_payload, _generation_identity,
    _optional_int, _proactive_session_id,
)
from socket_server_handlers import SocketHandlerRegistrationMixin
from socket_server_plugin_runtime import SocketPluginRuntimeMixin
from socket_server_proactive import dispatch_plugin_proactive_message
from socket_server_tts import forward_tts_message, schedule_tts_for_generation
from socket_server_turns import build_turn_commit_fields
from socket_server_desktop_control import SocketDesktopControlMixin
from socket_server_runtime_context import SocketRuntimeContext, SocketRuntimeContextMixin
from socket_server_visual import (
    VISUAL_CONTEXT_TTL_SECONDS as _VISUAL_CONTEXT_TTL_SECONDS,
    MAX_VISUAL_FRAME_BYTES as _MAX_VISUAL_FRAME_BYTES,
    VisualContextMixin,
)
from modules.tts.synthesizer import TTSClient
from modules.tts.visemes import normalize_viseme_cues
from socket_events import (
    AgentEvents,
    LLMEvents,
    LLMFinalData,
    PetEvents,
    SystemEvents,
    TTSEvents,
)
from starlette.types import ASGIApp

logger = logging.getLogger("socket-server")

JsonDict = dict[str, object]
PermissionRequestCallback = Callable[..., Awaitable[None]]
_SocketHandlerT = TypeVar("_SocketHandlerT", bound=Callable[..., Awaitable[None]])

_DEFAULT_RAG_LAYERS = ['profile', 'working', 'episodic', 'relationship', 'reflective', 'semantic']
_EMPTY_LLM_RESPONSE_MESSAGE = "模型没有返回可朗读内容，请重试，或把最大输出 tokens 调高到 256 以上。"




class JsonSender(Protocol):
    async def send_json(self, msg: JsonDict) -> None: ...


class SocketIOAsyncServer(Protocol):
    def event(self, handler: _SocketHandlerT) -> _SocketHandlerT: ...

    @overload
    def on(self, event: str, handler: Callable[..., Awaitable[None]], namespace: str | None = None) -> None: ...
    @overload
    def on(self, event: str, handler: None = None, namespace: str | None = None) -> Callable[[_SocketHandlerT], _SocketHandlerT]: ...

    async def emit(
        self,
        event: str,
        data: object | None = None,
        to: str | None = None,
        room: str | None = None,
        skip_sid: str | None = None,
        namespace: str | None = None,
        callback: object | None = None,
        ignore_queue: bool = False,
    ) -> None: ...


class SocketIOAsyncServerFactory(Protocol):
    def __call__(self, **kwargs: object) -> SocketIOAsyncServer: ...


class SocketIOASGIAppFactory(Protocol):
    def __call__(self, socketio_server: SocketIOAsyncServer, socketio_path: str = "socket.io") -> ASGIApp: ...


class SocketIOModule(Protocol):
    AsyncServer: SocketIOAsyncServerFactory
    ASGIApp: SocketIOASGIAppFactory


socketio = cast(SocketIOModule, cast(object, import_module("socketio")))




def _chat_task_error_message(exc: BaseException) -> str:
    if isinstance(exc, TurnIdentityConflictError):
        return "本次对话请求身份已被占用，请重新发送消息"
    if isinstance(exc, ChatPersistenceError):
        return "对话已生成，但保存失败，请检查数据库或后端日志后重试"
    message = str(exc).strip()
    if message.startswith("LLM API "):
        return message
    return "对话生成失败，请检查 LLM 设置或后端日志"




class DesktopPetSocketServer(
    SocketHandlerRegistrationMixin,
    VisualContextMixin,
    SocketPluginRuntimeMixin,
    SocketDesktopControlMixin,
    SocketRuntimeContextMixin,
):
    """
    Socket.IO 服务器
    - 管理客户端连接会话
    - 分发事件到对应处理器
    - 与现有 FastAPI HTTP / WS 并行运行
    """

    def __init__(self, *, allow_legacy_turn_pipeline: bool | None = None) -> None:
        self.logger = logger
        self.default_rag_layers = _DEFAULT_RAG_LAYERS
        # async_mode='asgi' 让 socketio 通过 ASGI mount 到 FastAPI
        self.sio: SocketIOAsyncServer = socketio.AsyncServer(
            async_mode="asgi",
            cors_allowed_origins=_parse_socket_allowed_origins(os.getenv("YUIZAKI_SOCKET_ALLOWED_ORIGINS") or os.getenv("YUIZAKI_ALLOWED_ORIGINS")),
            logger=False,
            engineio_logger=False,
        )
        self.asgi_app: ASGIApp = socketio.ASGIApp(self.sio, socketio_path="/socket.io")

        # 活跃会话
        self.sessions: dict[str, JsonDict] = {}
        self._latest_visual_frames: dict[str, JsonDict] = {}
        self._latest_visual_observations: dict[str, JsonDict] = {}
        self._visual_analysis_tasks: dict[str, asyncio.Task[None]] = {}
        self._visual_analysis_request_ids: dict[str, str] = {}
        self._visual_analysis_last_started: dict[str, float] = {}
        self._visual_analysis_last_completed: dict[str, float] = {}
        self._visual_analysis_attempts: dict[str, int] = {}
        self._visual_analysis_skipped: dict[str, int] = {}
        self._visual_ocr_attempts: dict[str, int] = {}
        self._visual_ocr_frame_ids: dict[str, str] = {}
        self._visual_capture_waiters: dict[str, asyncio.Future[str | None]] = {}
        self._visual_capture_requests: dict[str, JsonDict] = {}
        self._avatar_command_builder = SocketAvatarCommandBuilder()
        self._interruption_epoch = 0
        self._computer_use_last_stop_at: float | None = None
        self._computer_use_last_error: str | None = None
        self._voice_prepared_sessions: set[str] = set()
        self._voice_prepare_tasks: set[asyncio.Task[None]] = set()
        self._sid_generation_sessions: dict[str, set[str]] = {}
        self._allow_legacy_turn_pipeline = (
            str(os.getenv("YUIZAKI_ALLOW_LEGACY_TURN_PIPELINE", "")).strip().lower()
            in {"1", "true", "yes", "on"}
            if allow_legacy_turn_pipeline is None
            else bool(allow_legacy_turn_pipeline)
        )
        if self._allow_legacy_turn_pipeline:
            logger.warning(
                "Legacy Turn pipeline compatibility is enabled; semantic socket execution "
                "may bypass TurnService/outbox and should be migrated."
            )

        # 外部服务引用（在 app.py lifespan 中注入）
        self.llm_client: LLMClient | None = None
        self.vision_llm_client: LLMClient | None = None
        self.tts_client: TTSClient | None = None
        self.asr_manager: ASRManager | None = None
        self.svc_client: SVCClient | None = None
        self.generation_mgr: GenerationManager | None = None
        self.ocr_client: OCRClient | None = None
        self.runtime_context: SocketRuntimeContext = SocketRuntimeContext()
        self.experience_metrics = ExperienceMetricsStore()
        self.job_events = CompanionJobEventLog()
        self.perception_consent_authority = PerceptionConsentAuthority()
        perception_registry = PerceptionProviderRegistry(
            permission_checker=self._authorize_perception_request,
        )
        self.runtime: AgentRuntime = create_agent_runtime(
            schedule_context_factory=self._build_schedule_context,
            schedule_workspace_id_provider=self._active_workspace_id,
            schedule_interruption_epoch_provider=self._active_interruption_epoch,
            tool_outcome_observer=self.experience_metrics.record_tool_outcome,
            job_event_log=self.job_events,
            perception_registry=perception_registry,
        )
        perception_registry.register(AuthorizedHostPerceptionProvider(
            authorized_host_spec(
                name="desktop-screenshot",
                capability="screenshot",
                ttl_seconds=_VISUAL_CONTEXT_TTL_SECONDS,
                max_payload_bytes=(_MAX_VISUAL_FRAME_BYTES * 4 // 3) + 128 * 1024,
            ),
            CallableHostPerceptionCollector(self._collect_authorized_screenshot),
        ))
        for capability in (
            "screenshot", "target_window", "active_application", "selected_file", "clipboard",
        ):
            perception_registry.register(AuthorizedHostPerceptionProvider(
                authorized_host_spec(
                    name=f"electron-{capability}",
                    capability=capability,
                    user_selected=capability in {"target_window", "selected_file"},
                    ttl_seconds=15.0,
                    max_payload_bytes=(
                        (_MAX_VISUAL_FRAME_BYTES * 4 // 3) + 128 * 1024
                        if capability in {"screenshot", "target_window", "ocr"}
                        else 128 * 1024
                    ),
                ),
                ElectronPerceptionCollector(capability),
            ))
        perception_registry.register(AuthorizedHostPerceptionProvider(
            authorized_host_spec(
                name="desktop-ocr",
                capability="ocr",
                ttl_seconds=15.0,
                max_payload_bytes=128 * 1024,
            ),
            CallableHostPerceptionCollector(self._collect_authorized_ocr),
        ))
        self.tool_registry: ToolRegistry = self.runtime.tool_registry
        self.mcp_manager: MCPManager = self.runtime.mcp_manager
        self.policy_engine: PolicyEngine = self.runtime.policy_engine
        self.tool_executor: ToolExecutor = self.runtime.tool_executor
        # Tool calls received directly over Socket.IO do not carry an AgentRequestContext.
        # Bind the shared replay log at the server boundary while preserving ToolExecutor's
        # standalone API for callers that provide their own context/log.
        self.tool_executor.job_event_log = self.job_events
        self.step_executor: StepExecutor = self.runtime.step_executor
        self.agent_pipeline: AgentPipeline = self.runtime.agent_pipeline
        self.turn_service = self.runtime.turn_service
        self.trace_store: AgentTraceStore = self.runtime.trace_store
        self.plugin_manager: PluginManager = self.runtime.plugin_manager
        self.schedule_store: ScheduleStore = self.runtime.schedule_store
        self.scheduler: AgentScheduler = self.runtime.scheduler
        self.backend_api_token = os.getenv("YUIZAKI_BACKEND_API_TOKEN", "").strip()
        self._permission_request_tool_map: dict[str, str] = {}
        self._permission_request_scope_map: dict[str, str] = {}
        self._permission_request_sid_map: dict[str, str] = {}
        self._permission_request_resolved_map: dict[str, tuple[str, dict[str, object]]] = {}
        self._tool_cancellation_signals: dict[str, tuple[str, str, asyncio.Event]] = {}
        self._plugins_initialized: bool = False
        self._plugin_init_lock = asyncio.Lock()
        self._plugin_refresh_task: asyncio.Task[None] | None = None
        self.plugin_manager.set_proactive_dispatch(self._dispatch_plugin_proactive_message)

        self._register_handlers()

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

    def _active_turn_service(self):
        """Use the shared facade only while its ports still target this pipeline.

        Tests and embedding hosts historically replace ``agent_pipeline`` at runtime;
        this guard preserves that supported seam without silently executing through a
        stale facade bound to a different pipeline instance.
        """
        service = self.turn_service
        runner = getattr(getattr(service, "ports", None), "run", None)
        owner = getattr(runner, "__self__", None)
        return service if service is not None and owner is self.agent_pipeline else None

    def _semantic_turn_service(self):
        service = self._active_turn_service()
        if service is None and not self._allow_legacy_turn_pipeline:
            raise RuntimeError("TurnService is required for semantic socket execution")
        return service

    def _bind_generation_to_sid(self, sid: str, generation: object) -> None:
        session_id = _as_text(getattr(generation, "session_id", ""))
        if session_id:
            self._sid_generation_sessions.setdefault(sid, set()).add(session_id)

    def _generation_is_current(self, generation: object) -> bool:
        manager = self.generation_mgr
        cancel_signal = getattr(generation, "cancel", None)
        return bool(
            manager is not None
            and not bool(getattr(generation, "invalidated", False))
            and not (cancel_signal is not None and bool(cancel_signal.is_set()))
            and manager.get(_as_text(getattr(generation, "session_id", ""))) is generation
        )

    @staticmethod
    def _turn_commit_fields(
        commit: object | None,
        result: AgentPipelineResult | None = None,
    ) -> JsonDict:
        return build_turn_commit_fields(commit, result)

    def _next_avatar_sequence(self) -> int:
        return self._avatar_command_builder.next_sequence()

    def _build_avatar_command(
        self,
        pet_control: object,
        *,
        session_id: str,
        request_id: str | None = None,
        capability_revision: str | None = None,
    ) -> JsonDict | None:
        return self._avatar_command_builder.build(
            pet_control,
            session_id=session_id,
            request_id=request_id,
            capability_revision=capability_revision,
        )

    async def _emit_latency(self, target_sid: str, snapshot: Mapping[str, object]) -> None:
        self.experience_metrics.record_latency(snapshot)
        await self.sio.emit(SystemEvents.LATENCY, dict(snapshot), to=target_sid)

    def _schedule_voice_turn_preparation(self) -> None:
        schedule_voice_turn_preparation(
            self.llm_client,
            self.tts_client,
            self._voice_prepare_tasks,
        )

    # ─── 注入外部依赖 ─────────────────────────

    def inject_services(
        self,
        llm_client: LLMClient | None = None,
        vision_llm_client: LLMClient | None = None,
        tts_client: TTSClient | None = None,
        asr_manager: ASRManager | None = None,
        svc_client: SVCClient | None = None,
        generation_mgr: GenerationManager | None = None,
        ocr_client: OCRClient | None = None,
    ) -> None:
        """在 FastAPI lifespan 启动后注入已初始化的服务"""
        self.llm_client = llm_client
        self.vision_llm_client = vision_llm_client
        self.tts_client = tts_client
        self.asr_manager = asr_manager
        self.svc_client = svc_client
        self.generation_mgr = generation_mgr
        self.ocr_client = ocr_client
        logger.info("Services injected into SocketIO server")

    def _resolve_target_sid(self, preferred_sid: str | None = None) -> str | None:
        if preferred_sid and preferred_sid in self.sessions:
            return preferred_sid
        return next(iter(self.sessions.keys()), None)

    def _attach_chat_task_error_handler(
        self,
        task: asyncio.Task[None],
        *,
        sid: str,
        session_id: str,
        generation: object | None = None,
        code: str = "LLM_ERROR",
    ) -> None:
        def _on_done(done: asyncio.Task[None]) -> None:
            try:
                done.result()
            except asyncio.CancelledError:
                return
            except Exception as exc:
                logger.error("[SIO] chat task failed: %s", exc, exc_info=True)
                if isinstance(exc, TurnIdentityConflictError):
                    error_code = "AGENT_TURN_IDENTITY_CONFLICT"
                elif isinstance(exc, ChatPersistenceError):
                    error_code = "CHAT_PERSISTENCE_FAILED"
                else:
                    error_code = code
                asyncio.create_task(self.sio.emit(SystemEvents.ERROR, {
                    "code": error_code,
                    "message": _chat_task_error_message(exc),
                    "session_id": session_id,
                    **_generation_identity(generation),
                }, to=sid))

        task.add_done_callback(_on_done)

    async def _emit_empty_llm_response(
        self,
        sid: str,
        session_id: str,
        generation: object | None = None,
    ) -> None:
        logger.warning("[SIO] LLM returned empty reply for session %s; skipping TTS", session_id)
        await self.sio.emit(SystemEvents.ERROR, {
            "code": "LLM_EMPTY_RESPONSE",
            "message": _EMPTY_LLM_RESPONSE_MESSAGE,
            "session_id": session_id,
            **_generation_identity(generation),
        }, to=sid)

    async def _dispatch_plugin_proactive_message(
        self,
        *,
        plugin_id: str,
        message: str,
        session_id: str = "plugin-proactive",
        sid: str | None = None,
        pet_control_context: JsonDict | None = None,
        source: str | None = None,
        metadata: JsonDict | None = None,
    ) -> JsonDict:
        return await dispatch_plugin_proactive_message(
            self,
            plugin_id=plugin_id,
            message=message,
            session_id=session_id,
            sid=sid,
            pet_control_context=pet_control_context,
            source=source,
            metadata=metadata,
        )

    def _build_schedule_context(self, task: ScheduledTask) -> AgentRequestContext:
        return build_schedule_context(self, task)

    async def _forward_tts_message(self, target_sid: str, session_id: str, msg: JsonDict) -> None:
        await forward_tts_message(self, target_sid, session_id, msg)

    async def _run_tts_for_generation(self, gen_session_id: str, target_sid: str) -> None:
        await schedule_tts_for_generation(self, gen_session_id, target_sid)

    # ─── 事件处理器注册 ────────────────────────


    # ─── 公共方法 ──────────────────────────────

    async def emit_to_all(self, event: str, data: object) -> None:
        """向所有客户端广播"""
        await self.sio.emit(event, _event_payload(data))

    async def emit_to(self, sid: str, event: str, data: object) -> None:
        """向指定客户端发送"""
        await self.sio.emit(event, _event_payload(data), to=sid)

    @property
    def connected_count(self) -> int:
        return len(self.sessions)
