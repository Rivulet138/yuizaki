"""Socket.IO chat task error projection and client notifications."""
from __future__ import annotations

import asyncio
import logging

from modules.agent.turn_service import TurnIdentityConflictError
from socket_events import SystemEvents
from socket_server_payloads import _generation_identity
from socket_server_persistence import ChatPersistenceError

logger = logging.getLogger("socket-server")
_EMPTY_LLM_RESPONSE_MESSAGE = "模型没有返回可朗读内容，请重试，或把最大输出 tokens 调高到 256 以上。"


def _chat_task_error_message(exc: BaseException) -> str:
    if isinstance(exc, TurnIdentityConflictError):
        return "本次对话请求身份已被占用，请重新发送消息"
    if isinstance(exc, ChatPersistenceError):
        return "对话已生成，但保存失败，请检查数据库或后端日志后重试"
    message = str(exc).strip()
    if message.startswith("LLM API "):
        return message
    return "对话生成失败，请检查 LLM 设置或后端日志"


class SocketTaskErrorReportingMixin:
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
                logger.exception("[SIO] chat task failed")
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
