"""Project Agent stream messages to Socket.IO and feed the turn's TTS worker."""
from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from modules.core.state import Generation
from modules.tts.synthesizer import StreamingSentenceBuffer, TTSClient
from socket_events import LLMDeltaData, LLMEvents, PetEvents, SystemEvents
from socket_server_payloads import _as_text, _event_payload, _generation_identity
from socket_server_tts import run_streaming_tts

JsonDict = dict[str, object]


class AgentStreamAdapter:
    def __init__(
        self,
        server: Any,
        *,
        sid: str,
        session_id: str,
        generation: Generation,
        request_id: str,
        pet_control_context: JsonDict | None,
        tts_client: TTSClient | None,
        model: str | None,
        translate_text: Callable[..., Awaitable[str]],
        language_name: Callable[[TTSClient], str],
    ) -> None:
        self._server = server
        self._sid = sid
        self._session_id = session_id
        self._generation = generation
        self._request_id = request_id
        self._pet_control_context = pet_control_context
        self.sequence = 0
        self.terminal_replayed = False
        self._tts_stream_closed = False
        self._tts_queue: asyncio.Queue[str | None] | None = None
        self._tts_worker: asyncio.Task[None] | None = None
        self._sentence_buffer = StreamingSentenceBuffer() if tts_client is not None else None
        if tts_client is not None:
            self._tts_queue = asyncio.Queue(maxsize=2)
            self._tts_worker = asyncio.create_task(
                run_streaming_tts(
                    server, self._tts_queue, tts_client,
                    target_sid=sid,
                    generation_session_id=session_id,
                    generation=generation,
                    model=model,
                    translate_text=translate_text,
                    language_name=language_name,
                ),
                name=f"tts-stream-sio-{generation.generation_id}",
            )
            generation.tts_task = self._tts_worker

    async def _enqueue_tts_item(self, item: str | None) -> None:
        queue, worker = self._tts_queue, self._tts_worker
        if queue is None or worker is None or worker.done():
            return
        put_task = asyncio.create_task(queue.put(item))
        done, _ = await asyncio.wait(
            (put_task, worker),
            return_when=asyncio.FIRST_COMPLETED,
        )
        if worker in done and not put_task.done():
            put_task.cancel()
            await asyncio.gather(put_task, return_exceptions=True)
        elif put_task in done:
            put_task.result()

    def _cancel_tts(self) -> bool:
        if self._tts_worker is None or self._tts_worker.done():
            return False
        self._tts_worker.cancel()
        return True

    async def cancel_tts_and_wait(self) -> None:
        if self._cancel_tts():
            await self.wait_for_tts()

    async def close_tts_input(self) -> None:
        if self._tts_queue is not None and not self._tts_stream_closed:
            await self._enqueue_tts_item(None)

    async def wait_for_tts(self) -> None:
        if self._tts_worker is not None:
            try:
                await self._tts_worker
            except asyncio.CancelledError:
                pass

    async def send_json(self, msg: JsonDict) -> None:
        gen = self._generation
        if not self._server._generation_is_current(gen):
            return
        msg_type = msg.get("type")
        if msg_type == "token":
            token = _as_text(msg.get("content"))
            if token:
                await self._server.sio.emit(LLMEvents.DELTA, _event_payload(LLMDeltaData(
                    token=token,
                    index=self.sequence,
                    session_id=self._session_id,
                    generation_id=gen.generation_id,
                    turn_id=gen.turn_id,
                    request_id=gen.request_id,
                    interruption_epoch=gen.interruption_epoch,
                    version=gen.envelope_version,
                    sequence=self.sequence,
                )), to=self._sid)
                self.sequence += 1
                if self._sentence_buffer is not None and self._tts_queue is not None:
                    for segment in self._sentence_buffer.feed(token):
                        await self._enqueue_tts_item(segment)
        elif msg_type == "done":
            self.terminal_replayed = bool(msg.get("replayed"))
            if self._tts_queue is not None:
                if gen.full_text.strip():
                    if self._sentence_buffer is not None:
                        for segment in self._sentence_buffer.flush():
                            await self._enqueue_tts_item(segment)
                    await self._enqueue_tts_item(None)
                    self._tts_stream_closed = True
                else:
                    self._cancel_tts()
                    self._tts_stream_closed = True
                    await self._server._emit_empty_llm_response(self._sid, self._session_id, gen)
        elif msg_type == "pet_control":
            avatar_command = self._server._build_avatar_command(
                msg.get("pet_control", {}),
                session_id=self._session_id,
                request_id=self._request_id,
                capability_revision=_as_text((self._pet_control_context or {}).get("capabilityRevision")) or None,
            )
            await self._server.sio.emit(PetEvents.CONTROL, {
                "session_id": self._session_id,
                "generation_id": gen.generation_id,
                "turn_id": gen.turn_id,
                "request_id": gen.request_id,
                "interruption_epoch": gen.interruption_epoch,
                "version": gen.envelope_version,
                "pet_control": msg.get("pet_control", {}),
                **({"avatar_command": avatar_command} if avatar_command else {}),
            }, to=self._sid)
        elif msg_type == "error":
            self._cancel_tts()
            await self._server.sio.emit(SystemEvents.ERROR, {
                "code": "LLM_ERROR",
                "message": msg.get("error", "LLM error"),
                "session_id": self._session_id,
                **_generation_identity(gen),
            }, to=self._sid)
