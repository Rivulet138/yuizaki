"""Serialized Genie-TTS inference and cancellation lifecycle."""

from __future__ import annotations

import asyncio
import logging
import time
import weakref
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from modules.tts.companion_voice import CompanionVoiceOverride
from modules.tts.genie_runtime import generate_wav as _generate_wav
from modules.tts.latency_metrics import (
    _CANCEL_LATENCY_SAMPLES,
    _record_latency,
)
from modules.tts.visemes import normalize_viseme_cues

logger = logging.getLogger("yuizaki.tts")

GENIE_PCM_SAMPLE_RATE = 32_000
GENIE_PCM_CHANNELS = 1
GENIE_PCM_SAMPLE_WIDTH_BYTES = 2
_GENIE_RUNTIME_LOCKS: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = (
    weakref.WeakKeyDictionary()
)
def _genie_runtime_lock() -> asyncio.Lock:
    """Serialize access to Genie-TTS' process-global model, cache, and player state."""
    loop = asyncio.get_running_loop()
    lock = _GENIE_RUNTIME_LOCKS.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _GENIE_RUNTIME_LOCKS[loop] = lock
    return lock


class TTSInferenceMixin:
    """Own Genie inference serialization, PCM streaming, and cancellation."""

    @asynccontextmanager
    async def _use_companion_reference(self, voice: CompanionVoiceOverride | None) -> AsyncIterator[None]:
        if voice is None or not (voice.ref_audio or voice.ref_text):
            yield
            return

        scope = self._companion_reference(voice)
        setup = asyncio.create_task(asyncio.to_thread(scope.__enter__))
        try:
            await asyncio.shield(setup)
            yield
        finally:
            # Keep the engine locked until setup and restoration have finished, even on interruption.
            result, = await asyncio.gather(setup, return_exceptions=True)
            if not isinstance(result, BaseException):
                restore = asyncio.create_task(asyncio.to_thread(scope.__exit__, None, None, None))
                try:
                    await asyncio.shield(restore)
                except asyncio.CancelledError:
                    await asyncio.gather(restore, return_exceptions=True)
                    raise

    async def _run_cancellable_pcm_inference(
        self,
        ws: Any,
        gen: Any,
        text: str,
        sequence: int,
        language: str,
        voice: CompanionVoiceOverride | None,
    ) -> bool:
        """Forward Genie async PCM chunks without writing a temporary WAV file."""
        async with self._inference_lock, _genie_runtime_lock(), self._use_companion_reference(voice):
            if gen.invalidated or gen.cancel.is_set():
                return False

            async def _consume() -> bool:
                try:
                    stream = self._genie.tts_async(
                        character_name=self._character,
                        text=text,
                        language=language,
                        play=False,
                        split_sentence=self._split_sentence,
                        save_path=None,
                    )
                except TypeError as exc:
                    if 'language' not in str(exc):
                        raise
                    logger.warning(
                        'Genie-TTS async runtime does not support per-utterance language=%s; '
                        'falling back to the loaded character language for text=%r',
                        language,
                        text[:80],
                    )
                    stream = self._genie.tts_async(
                        character_name=self._character,
                        text=text,
                        play=False,
                        split_sentence=self._split_sentence,
                        save_path=None,
                    )
                chunk_index = 0
                async for raw_chunk in stream:
                    if gen.invalidated or gen.cancel.is_set():
                        await self._stop_active_inference()
                        return False
                    raw_audio: object = raw_chunk
                    visemes: list[dict[str, Any]] = []
                    if isinstance(raw_chunk, Mapping):
                        raw_audio = raw_chunk.get("audio")
                        visemes = normalize_viseme_cues(raw_chunk.get("visemes"))
                        if visemes:
                            self._observed_alignment = "viseme"
                            self._observed_visemes.update(cue["viseme"] for cue in visemes)
                    if not isinstance(raw_audio, (bytes, bytearray, memoryview)):
                        continue
                    pcm = bytes(raw_audio)
                    if not pcm:
                        continue
                    if sequence == 0 and chunk_index == 0 and hasattr(gen, "mark"):
                        gen.mark("tts_first_chunk")
                        gen.mark("tts_first_audio_ready")
                    duration_ms = round(
                        len(pcm)
                        / (GENIE_PCM_SAMPLE_RATE * GENIE_PCM_CHANNELS * GENIE_PCM_SAMPLE_WIDTH_BYTES)
                        * 1000,
                        1,
                    )
                    payload = {
                        "type": "tts_pcm",
                        "session_id": gen.session_id,
                        "generation_id": gen.generation_id,
                        "audio": pcm,
                        "audio_format": "pcm_s16le",
                        "sample_rate": GENIE_PCM_SAMPLE_RATE,
                        "channels": GENIE_PCM_CHANNELS,
                        "sample_width_bytes": GENIE_PCM_SAMPLE_WIDTH_BYTES,
                        "duration_ms": duration_ms,
                        "sequence": sequence,
                        "chunk_index": chunk_index,
                        "is_final": False,
                        "text": text if chunk_index == 0 else "",
                    }
                    if visemes:
                        payload["visemes"] = visemes
                    if hasattr(gen, "latency_snapshot"):
                        payload["latency"] = gen.latency_snapshot()
                    await _safe_send(ws, gen, payload)
                    chunk_index += 1
                if chunk_index == 0:
                    raise RuntimeError("Genie-TTS produced no PCM audio")
                return True

            worker = asyncio.create_task(
                _consume(),
                name=f"genie-tts-pcm-{getattr(gen, 'generation_id', 'unknown')}",
            )
            self._active_inference_task = worker
            try:
                return bool(await asyncio.shield(worker))
            except asyncio.CancelledError:
                if hasattr(gen, "mark"):
                    gen.mark("tts_cancel_requested")
                if not worker.done():
                    await self._stop_active_inference()
                    worker.cancel()
                await asyncio.gather(worker, return_exceptions=True)
                if hasattr(gen, "mark"):
                    gen.mark("tts_cancelled")
                raise
            finally:
                if self._active_inference_task is worker:
                    self._active_inference_task = None

    async def _run_cancellable_inference(
        self,
        gen: Any,
        text: str,
        wav_path: Path,
        language: str,
        voice: CompanionVoiceOverride | None,
    ) -> None:
        """Keep the engine serialized until a cancelled worker has really stopped."""
        async with self._inference_lock:
            await self._run_serialized_blocking_call(
                _generate_wav,
                self._genie,
                self._character,
                text,
                str(wav_path),
                self._split_sentence,
                language,
                cancellable=True,
                generation=gen,
                voice=voice,
                task_name=f"genie-tts-inference-{getattr(gen, 'generation_id', 'unknown')}",
            )

    async def _run_serialized_blocking_call(
        self,
        callback: Any,
        *args: Any,
        cancellable: bool = False,
        generation: Any = None,
        voice: CompanionVoiceOverride | None = None,
        operation_timing: dict[str, float] | None = None,
        task_name: str,
    ) -> Any:
        """Run one blocking Genie call without releasing shared state during cancellation."""
        queued_at = time.perf_counter()
        async with _genie_runtime_lock(), self._use_companion_reference(voice):
            if generation is not None and (generation.invalidated or generation.cancel.is_set()):
                return None
            operation_started = time.perf_counter()
            if operation_timing is not None:
                operation_timing["queue_ms"] = (operation_started - queued_at) * 1000
            worker = asyncio.create_task(asyncio.to_thread(callback, *args), name=task_name)
            if cancellable:
                self._active_inference_task = worker
            try:
                return await asyncio.shield(worker)
            except asyncio.CancelledError:
                if generation is not None and hasattr(generation, "mark"):
                    generation.mark("tts_cancel_requested")
                if cancellable and not worker.done():
                    await self._stop_active_inference()
                await asyncio.gather(worker, return_exceptions=True)
                if generation is not None and hasattr(generation, "mark"):
                    generation.mark("tts_cancelled")
                raise
            finally:
                if operation_timing is not None:
                    operation_timing["operation_ms"] = (time.perf_counter() - operation_started) * 1000
                if cancellable and self._active_inference_task is worker:
                    self._active_inference_task = None

    async def _stop_active_inference(self) -> bool:
        genie_stop = getattr(self._genie, "stop", None)
        if not callable(genie_stop):
            return False
        async with self._cancel_lock:
            active = self._active_inference_task
            if active is None or active.done():
                return False
            started = time.perf_counter()
            try:
                await asyncio.to_thread(genie_stop)
                self._last_cancel_ms = (time.perf_counter() - started) * 1000
                self._cancel_count += 1
                _record_latency(
                    _CANCEL_LATENCY_SAMPLES,
                    total=self._last_cancel_ms,
                )
                self.diagnostics.record(
                    "interruption",
                    self._last_cancel_ms,
                    ok=True,
                    recovered=True,
                    recovery_latency_ms=self._last_cancel_ms,
                )
                return True
            except (OSError, RuntimeError, TypeError, ValueError) as exc:
                self._last_cancel_ms = (time.perf_counter() - started) * 1000
                self.diagnostics.record(
                    "interruption",
                    self._last_cancel_ms,
                    ok=False,
                    error_kind="cancel_failed",
                    recovered=False,
                    recovery_latency_ms=self._last_cancel_ms,
                )
                logger.warning("Failed to stop active Genie-TTS inference: %s", exc)
                return False


async def _safe_send(ws: Any, gen: Any, msg: dict[str, Any]) -> None:
    if gen.invalidated or gen.cancel.is_set():
        return
    try:
        await ws.send_json(msg)
    except Exception as exc:  # noqa: BLE001 - socket implementations expose varied send errors
        logger.warning("Failed to send TTS WS message: %s", exc)
