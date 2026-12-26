"""TTS socket event normalization and forwarding."""
from __future__ import annotations

from collections.abc import Callable

import logging
from typing import Any, Protocol

from socket_server_payloads import _as_int, _as_text
from modules.tts.visemes import normalize_viseme_cues
from socket_events import SystemEvents, TTSEvents

logger = logging.getLogger("socket-server")
JsonDict = dict[str, object]

async def forward_tts_message(server: Any, target_sid: str, session_id: str, msg: JsonDict) -> None:
    msg_type = msg.get("type")
    if msg_type == "tts_pcm":
        raw_audio = msg.get("audio")
        if not isinstance(raw_audio, (bytes, bytearray, memoryview)) or not raw_audio:
            return
        payload = {
            "audio": bytes(raw_audio),
            "audio_format": _as_text(msg.get("audio_format"), "pcm_s16le"),
            "sample_rate": _as_int(msg.get("sample_rate"), 32_000),
            "channels": _as_int(msg.get("channels"), 1),
            "sample_width_bytes": _as_int(msg.get("sample_width_bytes"), 2),
            "duration_ms": msg.get("duration_ms"),
            "session_id": session_id,
            "generation_id": _as_text(msg.get("generation_id")),
            "turn_id": _as_text(msg.get("turn_id")),
            "request_id": _as_text(msg.get("request_id")),
            "interruption_epoch": _as_int(msg.get("interruption_epoch"), 0),
            "version": _as_int(msg.get("version"), 1),
            "sequence": _as_int(msg.get("sequence"), 0),
            "chunk_index": _as_int(msg.get("chunk_index"), 0),
            "is_final": False,
            "text": _as_text(msg.get("text")),
        }
        visemes = normalize_viseme_cues(msg.get("visemes"))
        if visemes:
            payload["visemes"] = visemes
        await server.sio.emit(TTSEvents.CHUNK, payload, to=target_sid)
    elif msg_type == "tts_audio":
        audio_url = _as_text(msg.get("audio_url"))
        if not audio_url:
            return
        is_final = bool(msg.get("is_final", True))
        event_name = TTSEvents.DONE if is_final else TTSEvents.CHUNK
        payload = {
            "audio_url": audio_url,
            "session_id": session_id,
            "generation_id": _as_text(msg.get("generation_id")),
            "turn_id": _as_text(msg.get("turn_id")),
            "request_id": _as_text(msg.get("request_id")),
            "interruption_epoch": _as_int(msg.get("interruption_epoch"), 0),
            "version": _as_int(msg.get("version"), 1),
            "sequence": _as_int(msg.get("sequence"), 0),
            "is_final": is_final,
            "text": _as_text(msg.get("text")),
            "duration_ms": msg.get("duration_ms"),
        }
        await server.sio.emit(event_name, payload, to=target_sid)
    elif msg_type == "tts_complete":
        await server.sio.emit(TTSEvents.DONE, {
            "session_id": session_id,
            "generation_id": _as_text(msg.get("generation_id")),
            "turn_id": _as_text(msg.get("turn_id")),
            "request_id": _as_text(msg.get("request_id")),
            "interruption_epoch": _as_int(msg.get("interruption_epoch"), 0),
            "version": _as_int(msg.get("version"), 1),
            "sequence": _as_int(msg.get("sequence"), 0),
            "is_final": True,
            "complete": True,
        }, to=target_sid)
    elif msg_type == "error":
        await server.sio.emit(SystemEvents.ERROR, {
            "code": "TTS_ERROR",
            "message": _as_text(msg.get("error"), "TTS generation failed"),
            "session_id": session_id,
            "generation_id": _as_text(msg.get("generation_id")),
            "turn_id": _as_text(msg.get("turn_id")),
            "request_id": _as_text(msg.get("request_id")),
            "interruption_epoch": _as_int(msg.get("interruption_epoch"), 0),
            "version": _as_int(msg.get("version"), 1),
        }, to=target_sid)
    latency = msg.get("latency")
    if isinstance(latency, dict):
        await server._emit_latency(target_sid, latency)


class TTSMessageForwarder(Protocol):
    async def __call__(self, target_sid: str, session_id: str, msg: JsonDict) -> None: ...


class GenerationTTSMessageAdapter:
    """Stamp legacy TTS messages with the active generation identity."""

    def __init__(
        self,
        *,
        generation: object,
        generation_session_id: str,
        target_sid: str,
        is_generation_current: Callable[[object], bool],
        forward_message: TTSMessageForwarder,
    ) -> None:
        self._generation = generation
        self._generation_session_id = generation_session_id
        self._target_sid = target_sid
        self._is_generation_current = is_generation_current
        self._forward_message = forward_message

    async def send_json(self, msg: JsonDict) -> None:
        if not self._is_generation_current(self._generation):
            return
        msg.setdefault("version", getattr(self._generation, "envelope_version", None))
        msg.setdefault("generation_id", getattr(self._generation, "generation_id", None))
        msg.setdefault("turn_id", getattr(self._generation, "turn_id", None))
        msg.setdefault("request_id", getattr(self._generation, "request_id", None))
        msg.setdefault("interruption_epoch", getattr(self._generation, "interruption_epoch", None))
        await self._forward_message(self._target_sid, self._generation_session_id, msg)


class TranslatedGeneration:
    """Preserve generation metadata while replacing only the spoken text."""

    def __init__(self, source: object, full_text: str) -> None:
        self._source = source
        self.full_text = full_text

    def __getattr__(self, name: str) -> Any:
        return getattr(self._source, name)
