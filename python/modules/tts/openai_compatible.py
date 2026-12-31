from __future__ import annotations

import asyncio
import io
import logging
import time
import wave
from pathlib import Path
from typing import Any

import httpx

from modules.core.paths import DEFAULT_AUDIO_CACHE_DIR
from modules.system.voice_diagnostics import VoiceDiagnostics
from modules.tts.capabilities import resolve_tts_provider_capabilities
from modules.tts.companion_voice import CompanionVoiceOverride
from modules.tts.preview_audio import encode_preview_wav
from modules.tts.text_processing import _split_tts_segments

logger = logging.getLogger("yuizaki.tts.openai_compatible")


def normalize_speech_endpoint(base_url: str) -> str:
    normalized = base_url.strip().rstrip("/")
    if not normalized:
        return ""
    if normalized.endswith("/audio/speech"):
        return normalized
    if normalized.endswith("/v1"):
        return f"{normalized}/audio/speech"
    return f"{normalized}/v1/audio/speech"


class OpenAICompatibleTTSClient:
    """Sentence-streaming adapter for OpenAI-compatible speech endpoints."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str = "",
        model: str = "tts-1",
        voice: str = "alloy",
        timeout: float = 60.0,
        response_format: str = "wav",
        pcm_sample_rate: int = 24000,
        audio_cache_dir: Path = DEFAULT_AUDIO_CACHE_DIR,
        transport: httpx.AsyncBaseTransport | None = None,
        diagnostics: VoiceDiagnostics | None = None,
    ) -> None:
        self._endpoint = normalize_speech_endpoint(base_url)
        self._api_key = api_key.strip()
        self._model = model.strip() or "tts-1"
        self._voice = voice.strip() or "alloy"
        self._timeout = max(1.0, float(timeout))
        if response_format not in {"wav", "pcm"}:
            raise ValueError("TTS response format must be wav or pcm")
        if not 8000 <= pcm_sample_rate <= 192000:
            raise ValueError("TTS PCM sample rate must be between 8000 and 192000 Hz")
        self._response_format = response_format
        self._pcm_sample_rate = pcm_sample_rate
        self.audio_cache_dir = audio_cache_dir
        self._transport = transport
        self.diagnostics = diagnostics or VoiceDiagnostics()
        self._client: httpx.AsyncClient | None = None
        self._available = False
        self._active_requests: set[asyncio.Task[Any]] = set()
        self._last_generation_ms: float | None = None
        self._last_cancel_ms: float | None = None
        self._cancel_count = 0
        self._last_error: str | None = None

    @property
    def is_enabled(self) -> bool:
        return self._available

    @property
    def is_warming_up(self) -> bool:
        return False

    async def connect(self, *, background: bool = False) -> None:
        del background
        if self._client is None:
            headers = {"Authorization": f"Bearer {self._api_key}"} if self._api_key else {}
            self._client = httpx.AsyncClient(
                headers=headers,
                timeout=self._timeout,
                transport=self._transport,
            )
        self._available = bool(self._endpoint and self._model and self._voice)
        self._last_error = None if self._available else "OpenAI-compatible TTS configuration is incomplete"

    async def ensure_ready(self) -> bool:
        if self._client is None:
            await self.connect()
        return self._available

    async def disconnect(self) -> None:
        await asyncio.gather(*(self._cancel_request(request) for request in tuple(self._active_requests)))
        if self._client is not None:
            await self._client.aclose()
        self._client = None
        self._available = False

    async def warmup(self, *, background: bool = False, force: bool = False) -> bool:
        del background, force
        return await self.ensure_ready()

    def status_snapshot(self) -> dict[str, Any]:
        transport = "pcm_s16le" if self._response_format == "pcm" else "wav"
        return {
            "provider": "openai-compatible",
            "available": self._available,
            "loading": False,
            "warming_up": False,
            "warmup_running": False,
            "warmup_done": self._available,
            "inference_running": any(not request.done() for request in self._active_requests),
            "model": self._model,
            "voice": self._voice,
            "endpoint_configured": bool(self._endpoint),
            "streaming_transport": transport,
            "streaming_sample_rate": self._pcm_sample_rate if self._response_format == "pcm" else None,
            "last_generation_ms": _round_ms(self._last_generation_ms),
            "last_cancel_ms": _round_ms(self._last_cancel_ms),
            "cancel_count": self._cancel_count,
            "last_error": self._last_error,
            "voice_diagnostics": self.diagnostics.snapshot(),
            "capabilities": resolve_tts_provider_capabilities(
                "openai-compatible",
                output_transport=transport if self._available else "unavailable",
            ),
        }

    async def synthesize(self, ws: Any, gen: Any, *, voice: CompanionVoiceOverride | None = None) -> None:
        text = str(getattr(gen, "full_text", "")).strip()
        if not text:
            return
        sequence = -1
        for sequence, segment in enumerate(_split_tts_segments(text)):
            if not await self.synthesize_stream_segment(ws, gen, segment, sequence):
                return
        await self.complete_stream(ws, gen, sequence + 1)

    async def synthesize_stream_segment(
        self,
        ws: Any,
        gen: Any,
        text: str,
        sequence: int,
        *,
        voice: CompanionVoiceOverride | None = None,
    ) -> bool:
        segment = text.strip()
        if not segment or _generation_cancelled(gen):
            return False
        if sequence == 0 and hasattr(gen, "mark"):
            gen.mark("tts_requested")
        if not await self.ensure_ready() or _generation_cancelled(gen):
            return False
        if sequence == 0 and hasattr(gen, "mark"):
            gen.mark("tts_started")

        started = time.perf_counter()
        request: asyncio.Task[Any] | None = None
        cancellation: asyncio.Task[bool] | None = None
        try:
            request = asyncio.create_task(
                self._stream_pcm(ws, gen, segment, sequence, started)
                if self._response_format == "pcm" else self._request_audio(segment)
            )
            self._active_requests.add(request)
            cancellation = asyncio.create_task(gen.cancel.wait())
            await asyncio.wait({request, cancellation}, return_when=asyncio.FIRST_COMPLETED)
            if _generation_cancelled(gen):
                await self._cancel_request(request)
                return False
            audio = await request
            if self._response_format == "pcm":
                self._last_generation_ms = (time.perf_counter() - started) * 1000
                self._last_error = None
                return bool(audio)
            if _generation_cancelled(gen):
                return False

            duration_ms = _wav_duration_ms(audio)

            self.audio_cache_dir.mkdir(parents=True, exist_ok=True)
            wav_path = self.audio_cache_dir / f"{gen.generation_id}-stream-{sequence:03d}.wav"
            await asyncio.to_thread(wav_path.write_bytes, audio)
            if _generation_cancelled(gen):
                return False

            self._last_generation_ms = (time.perf_counter() - started) * 1000
            if sequence == 0:
                self.diagnostics.record("first_audio", self._last_generation_ms)
            self._last_error = None
            if sequence == 0 and hasattr(gen, "mark"):
                gen.mark("tts_first_chunk")
                gen.mark("tts_first_audio_ready")
            payload: dict[str, Any] = {
                "type": "tts_audio",
                "session_id": gen.session_id,
                "generation_id": gen.generation_id,
                "audio_url": f"/audio/{wav_path.name}",
                "sequence": sequence,
                "is_final": False,
                "text": segment,
                "duration_ms": duration_ms,
            }
            if hasattr(gen, "latency_snapshot"):
                payload["latency"] = gen.latency_snapshot()
            await _safe_send(ws, gen, payload)
            return True
        except asyncio.CancelledError:
            await self._cancel_request(request)
            if _generation_cancelled(gen):
                return False
            raise
        except (httpx.HTTPError, OSError, RuntimeError, ValueError) as exc:
            self._last_generation_ms = (time.perf_counter() - started) * 1000
            self.diagnostics.record("tts", self._last_generation_ms, ok=False, error_kind="generation_failed")
            self._last_error = f"TTS generation failed: {exc}"
            logger.error(
                "[%s/%s] OpenAI-compatible TTS segment %d failed: %s",
                gen.session_id,
                gen.generation_id,
                sequence,
                exc,
            )
            await _safe_send(ws, gen, {
                "type": "error",
                "session_id": gen.session_id,
                "generation_id": gen.generation_id,
                "error": self._last_error,
            })
            return False
        finally:
            if cancellation is not None:
                cancellation.cancel()
                await asyncio.gather(cancellation, return_exceptions=True)
            if request is not None:
                if not request.done():
                    await self._cancel_request(request)
                self._active_requests.discard(request)

    async def _stream_pcm(self, ws: Any, gen: Any, text: str, sequence: int, started: float) -> bool:
        if self._client is None:
            raise RuntimeError("TTS client is not connected")
        # OpenAI-compatible PCM is signed 16-bit little-endian mono. Its sample
        # rate is specified by the provider and selected in settings.
        async with self._client.stream(
            "POST",
            self._endpoint,
            json={"model": self._model, "voice": self._voice, "input": text, "response_format": "pcm"},
            headers={"Accept": "application/octet-stream"},
        ) as response:
            response.raise_for_status()
            content_type = response.headers.get("content-type", "").lower()
            if any(value in content_type for value in ("json", "text/", "audio/wav", "audio/x-wav", "audio/mpeg")):
                raise RuntimeError("TTS provider did not return raw PCM. Select WAV or enable PCM on the provider")
            chunk_index = 0
            pending = b""
            # 200 ms chunks bound browser scheduling overhead while delivering
            # the first audio before the complete sentence has been generated.
            chunk_size = max(2, self._pcm_sample_rate * 2 // 5)
            async for raw_chunk in response.aiter_bytes(chunk_size=chunk_size):
                if _generation_cancelled(gen):
                    return False
                pending += raw_chunk
                aligned_size = len(pending) - len(pending) % 2
                if not aligned_size:
                    continue
                audio, pending = pending[:aligned_size], pending[aligned_size:]
                if sequence == 0 and chunk_index == 0:
                    self.diagnostics.record("first_audio", (time.perf_counter() - started) * 1000)
                    if hasattr(gen, "mark"):
                        gen.mark("tts_first_chunk")
                        gen.mark("tts_first_audio_ready")
                payload: dict[str, Any] = {
                    "type": "tts_pcm",
                    "session_id": gen.session_id,
                    "generation_id": gen.generation_id,
                    "audio": audio,
                    "audio_format": "pcm_s16le",
                    "sample_rate": self._pcm_sample_rate,
                    "channels": 1,
                    "sample_width_bytes": 2,
                    "duration_ms": round(len(audio) / (self._pcm_sample_rate * 2) * 1000, 1),
                    "sequence": sequence,
                    "chunk_index": chunk_index,
                    "is_final": False,
                    "text": text if chunk_index == 0 else "",
                }
                if hasattr(gen, "latency_snapshot"):
                    payload["latency"] = gen.latency_snapshot()
                await _safe_send(ws, gen, payload)
                chunk_index += 1
            if pending:
                raise RuntimeError("TTS provider returned an incomplete 16-bit PCM sample")
            if not chunk_index:
                raise RuntimeError("TTS provider returned empty PCM audio")
            return True

    async def complete_stream(self, ws: Any, gen: Any, sequence: int) -> None:
        if _generation_cancelled(gen):
            return
        if hasattr(gen, "mark"):
            gen.mark("tts_completed")
        payload: dict[str, Any] = {
            "type": "tts_complete",
            "session_id": gen.session_id,
            "generation_id": gen.generation_id,
            "sequence": sequence,
            "is_final": True,
        }
        if hasattr(gen, "latency_snapshot"):
            payload["latency"] = gen.latency_snapshot()
        await _safe_send(ws, gen, payload)

    async def test_connection(self) -> dict[str, Any]:
        if not await self.ensure_ready():
            return {"ok": False, "message": self._last_error, "runtime": self.status_snapshot()}
        started = time.perf_counter()
        try:
            audio = await self._request_audio("This is a voice preview.")
            if self._response_format == "pcm":
                buffer = io.BytesIO()
                with wave.open(buffer, "wb") as wav:
                    wav.setnchannels(1)
                    wav.setsampwidth(2)
                    wav.setframerate(self._pcm_sample_rate)
                    wav.writeframes(audio)
                audio = buffer.getvalue()
            preview = encode_preview_wav(audio)
            self._last_generation_ms = (time.perf_counter() - started) * 1000
            self._last_error = None
        except (httpx.HTTPError, OSError, RuntimeError, ValueError, wave.Error) as exc:
            self._last_error = f"TTS preview failed: {exc}"
            return {"ok": False, "message": self._last_error, "runtime": self.status_snapshot()}
        return {
            "ok": True,
            "audio_wav_base64": preview,
            "runtime": self.status_snapshot(),
        }

    async def _request_audio(self, text: str) -> bytes:
        if self._client is None:
            raise RuntimeError("TTS client is not connected")
        response = await self._client.post(
            self._endpoint,
            json={
                "model": self._model,
                "voice": self._voice,
                "input": text,
                "response_format": self._response_format,
            },
            headers={"Accept": "application/octet-stream" if self._response_format == "pcm" else "audio/wav"},
        )
        response.raise_for_status()
        if not response.content:
            raise RuntimeError("TTS provider returned empty audio")
        if self._response_format == "pcm":
            content_type = response.headers.get("content-type", "").lower()
            if any(value in content_type for value in ("json", "text/", "audio/wav", "audio/x-wav", "audio/mpeg")):
                raise RuntimeError("TTS provider did not return raw PCM. Select WAV or enable PCM on the provider")
            if len(response.content) % 2:
                raise RuntimeError("TTS provider returned an incomplete 16-bit PCM sample")
        return response.content

    async def _cancel_request(self, request: asyncio.Task[Any] | None) -> None:
        if request is None or request not in self._active_requests:
            return
        self._active_requests.discard(request)
        if request.done() and not request.cancelled():
            await asyncio.gather(request, return_exceptions=True)
            return
        started = time.perf_counter()
        request.cancel()
        await asyncio.gather(request, return_exceptions=True)
        self._last_cancel_ms = (time.perf_counter() - started) * 1000
        self._cancel_count += 1
        self.diagnostics.record(
            "interruption",
            self._last_cancel_ms,
            ok=True,
            recovered=True,
            recovery_latency_ms=self._last_cancel_ms,
        )


def _generation_cancelled(gen: Any) -> bool:
    return bool(gen.invalidated or gen.cancel.is_set())


async def _safe_send(ws: Any, gen: Any, payload: dict[str, Any]) -> None:
    if _generation_cancelled(gen):
        return
    await ws.send_json(payload)


def _round_ms(value: float | None) -> float | None:
    return None if value is None else round(value, 1)


def _wav_duration_ms(audio: bytes) -> float | None:
    """Read duration without decoding; malformed provider output stays compatible."""

    try:
        with wave.open(io.BytesIO(audio), "rb") as wav_file:
            frame_rate = wav_file.getframerate()
            frame_count = wav_file.getnframes()
        if frame_rate <= 0:
            return None
        return round(frame_count / frame_rate * 1000, 1)
    except (EOFError, OSError, wave.Error):
        return None
