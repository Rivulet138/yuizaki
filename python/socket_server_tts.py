"""TTS socket event normalization and forwarding."""
from __future__ import annotations

import logging
from typing import Any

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

