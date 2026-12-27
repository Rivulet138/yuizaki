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
from dataclasses import dataclass
from typing import Any

from modules.agent import (
    AgentRuntime,
    fetch_plugin_snapshot,
    register_plugin_tools,
)
from modules.agent.agent_trace_store import AgentTraceStore
from modules.agent.context import (
    AgentPipelineResult,
)
from modules.agent.mcp_manager import MCPManager
from modules.agent.pipeline import AgentPipeline
from modules.agent.policy_engine import PolicyEngine
from modules.agent.schedule_store import ScheduleStore
from modules.agent.scheduler import AgentScheduler
from modules.agent.step_executor import StepExecutor
from modules.agent.tool_executor import ToolExecutor
from modules.agent.tool_registry import ToolRegistry
from modules.agent_plugins.manager import PluginManager
from modules.asr.transcriber import ASRManager
from modules.core.state import GenerationManager
from modules.llm.client import LLMClient
from modules.ocr.recognizer import OCRClient
from modules.svc.converter import SVCClient
from modules.tts.synthesizer import TTSClient
from modules.tts.visemes import normalize_viseme_cues
from socket_events import (
    AgentEvents,
    LLMEvents,
    LLMFinalData,
    PetEvents,
    TTSEvents,
)
from socket_server_avatar import SocketAvatarCommandBuilder
from socket_server_facade import SocketServerFacadeMixin
from socket_server_desktop_actions import (
    desktop_action_status,
    disable_desktop_actions,
    discover_desktop_actions,
    emergency_stop_desktop_actions,
    enable_desktop_actions,
    grant_desktop_app,
    heartbeat_desktop_actions,
    rearm_desktop_actions,
)
from socket_server_desktop_control import SocketDesktopControlMixin
from socket_server_errors import SocketTaskErrorReportingMixin
from socket_server_handlers import (
    SocketHandlerRegistrationMixin,
    chat_composition,
    memory_composition,
    system_composition,
    tool_composition,
    voice_composition,
)
from socket_server_payloads import (
    _agent_result_payload,
    _as_int,
    _as_text,
    _optional_int,
    _proactive_session_id,
)
from socket_server_persistence import ChatPersistenceError
from socket_server_plugin_runtime import SocketPluginRuntimeMixin
from socket_server_runtime_context import (
    SocketRuntimeContext,
    SocketRuntimeContextMixin,
)
from socket_server_bootstrap import BootstrapDependencies, bootstrap_socket_runtime
from socket_server_security import _parse_socket_allowed_origins
from socket_server_transport import JsonDict, SocketIOAsyncServer, socketio
from socket_server_turns import SocketTurnLifecycleMixin, build_turn_commit_fields
from socket_server_visual import VisualContextMixin
from socket_server_voice import (
    _translate_tts_text_to_japanese,
    schedule_voice_turn_preparation,
)
from starlette.types import ASGIApp

_DEFAULT_RAG_LAYERS = ['profile', 'working', 'episodic', 'relationship', 'reflective', 'semantic']


logger = logging.getLogger("socket-server")

class DesktopPetSocketServer(
    SocketHandlerRegistrationMixin,
    SocketTurnLifecycleMixin,
    VisualContextMixin,
    SocketPluginRuntimeMixin,
    SocketDesktopControlMixin,
    SocketRuntimeContextMixin,
    SocketTaskErrorReportingMixin,
    SocketServerFacadeMixin,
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
        bootstrap = bootstrap_socket_runtime(BootstrapDependencies(
            schedule_context_factory=self._build_schedule_context,
            schedule_workspace_id_provider=self._active_workspace_id,
            schedule_interruption_epoch_provider=self._active_interruption_epoch,
            permission_checker=self._authorize_perception_request,
            collect_authorized_screenshot=self._collect_authorized_screenshot,
            collect_authorized_ocr=self._collect_authorized_ocr,
        ))
        self.experience_metrics = bootstrap.experience_metrics
        self.job_events = bootstrap.job_events
        self.perception_consent_authority = bootstrap.perception_consent_authority
        self.runtime: AgentRuntime = bootstrap.runtime
        self.tool_registry: ToolRegistry = bootstrap.tool_registry
        self.mcp_manager: MCPManager = bootstrap.mcp_manager
        self.policy_engine: PolicyEngine = bootstrap.policy_engine
        self.tool_executor: ToolExecutor = bootstrap.tool_executor
        # Tool calls received directly over Socket.IO do not carry an AgentRequestContext.
        # Bind the shared replay log at the server boundary while preserving ToolExecutor's
        # standalone API for callers that provide their own context/log.
        self.step_executor: StepExecutor = bootstrap.step_executor
        self.agent_pipeline: AgentPipeline = bootstrap.agent_pipeline
        self.turn_service = bootstrap.turn_service
        self.trace_store: AgentTraceStore = bootstrap.trace_store
        self.plugin_manager: PluginManager = bootstrap.plugin_manager
        self.schedule_store: ScheduleStore = bootstrap.schedule_store
        self.scheduler: AgentScheduler = bootstrap.scheduler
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

    def _schedule_voice_turn_preparation(self) -> None:
        schedule_voice_turn_preparation(
            self.llm_client,
            self.tts_client,
            self._voice_prepare_tasks,
        )

    # ─── 事件处理器注册 ────────────────────────
