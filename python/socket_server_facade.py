"""Small transport-facing adapters for :mod:`socket_server`.

The main Socket.IO server owns lifecycle wiring and handler registration. These
methods keep service injection and outbound adapter calls behind a narrow mixin
so the server facade does not also contain every transport projection.
"""
from __future__ import annotations

from collections.abc import Mapping

from modules.agent.context import AgentRequestContext
from modules.agent.schedule_store import ScheduledTask
from modules.asr.transcriber import ASRManager
from modules.core.state import GenerationManager
from modules.llm.client import LLMClient
from modules.ocr.recognizer import OCRClient
from modules.svc.converter import SVCClient
from modules.tts.synthesizer import TTSClient
from socket_events import SystemEvents
from socket_server_payloads import _event_payload
from socket_server_proactive import dispatch_plugin_proactive_message
from socket_server_schedule import build_schedule_context
from socket_server_transport import JsonDict
from socket_server_tts import forward_tts_message, schedule_tts_for_generation


class SocketServerFacadeMixin:
    async def _emit_latency(self, target_sid: str, snapshot: Mapping[str, object]) -> None:
        self.experience_metrics.record_latency(snapshot)
        await self.sio.emit(SystemEvents.LATENCY, dict(snapshot), to=target_sid)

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
        """在 FastAPI lifespan 启动后注入已初始化的服务。"""
        self.llm_client = llm_client
        self.vision_llm_client = vision_llm_client
        self.tts_client = tts_client
        self.asr_manager = asr_manager
        self.svc_client = svc_client
        self.generation_mgr = generation_mgr
        self.ocr_client = ocr_client
        self.logger.info("Services injected into SocketIO server")

    def _resolve_target_sid(self, preferred_sid: str | None = None) -> str | None:
        if preferred_sid and preferred_sid in self.sessions:
            return preferred_sid
        return next(iter(self.sessions.keys()), None)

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

    async def _forward_tts_message(
        self,
        target_sid: str,
        session_id: str,
        msg: JsonDict,
    ) -> None:
        await forward_tts_message(self, target_sid, session_id, msg)

    async def _run_tts_for_generation(
        self,
        gen_session_id: str,
        target_sid: str,
        *,
        workspace_id: str | None,
    ) -> None:
        await schedule_tts_for_generation(self, gen_session_id, target_sid, workspace_id=workspace_id)

    async def emit_to_all(self, event: str, data: object) -> None:
        """向所有客户端广播。"""
        await self.sio.emit(event, _event_payload(data))

    async def emit_to(self, sid: str, event: str, data: object) -> None:
        """向指定客户端发送。"""
        await self.sio.emit(event, _event_payload(data), to=sid)

    @property
    def connected_count(self) -> int:
        return len(self.sessions)
