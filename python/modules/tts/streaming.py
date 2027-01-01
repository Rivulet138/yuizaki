"""Streaming TTS output flow shared by the desktop voice client."""

from __future__ import annotations

import logging
import time
from typing import Any

from modules.tts.companion_voice import CompanionVoiceOverride
from modules.tts.inference import _safe_send
from modules.tts.latency_metrics import (
    _GENERATION_LATENCY_SAMPLES,
    _READY_WAIT_LATENCY_SAMPLES,
    _record_latency,
)

logger = logging.getLogger("yuizaki.tts.streaming")


class TTSStreamingMixin:
    """PCM and WAV streaming lifecycle for TTSClient."""

    async def synthesize_stream_segment(
        self, ws: Any, gen: Any, text: str, sequence: int, *, voice: CompanionVoiceOverride | None = None,
    ) -> bool:
        segment = text.strip()
        if not segment or gen.invalidated or gen.cancel.is_set():
            return False
        ready_started = time.perf_counter()
        if sequence == 0 and hasattr(gen, "mark"):
            gen.mark("tts_requested")
        if not await self.ensure_ready():
            return False
        if gen.invalidated or gen.cancel.is_set():
            return False
        if sequence == 0:
            self._record_ready_wait(gen, ready_started)

        if sequence == 0 and hasattr(gen, "mark"):
            gen.mark("tts_started")
        self.audio_cache_dir.mkdir(parents=True, exist_ok=True)
        wav_path = self.audio_cache_dir / f"{gen.generation_id}-stream-{sequence:03d}.wav"
        utterance_language = self._utterance_language(segment, voice)
        started = time.perf_counter()
        try:
            if self._supports_pcm_streaming():
                generated = await self._run_cancellable_pcm_inference(
                    ws,
                    gen,
                    segment,
                    sequence,
                    utterance_language,
                    voice,
                )
                self._last_generation_ms = (time.perf_counter() - started) * 1000
                self._last_error = None
                if generated:
                    _record_latency(
                        _GENERATION_LATENCY_SAMPLES,
                        total=self._last_generation_ms,
                    )
                return generated

            await self._run_cancellable_inference(
                gen,
                segment,
                wav_path,
                utterance_language,
                voice,
            )
            if gen.invalidated or gen.cancel.is_set():
                return False
            self._last_generation_ms = (time.perf_counter() - started) * 1000
            self._last_error = None
            if sequence == 0 and hasattr(gen, "mark"):
                gen.mark("tts_first_chunk")
                gen.mark("tts_first_audio_ready")
            if sequence == 0:
                self.diagnostics.record_elapsed("first_audio", started)
            payload = {
                "type": "tts_audio",
                "session_id": gen.session_id,
                "generation_id": gen.generation_id,
                "audio_url": f"/audio/{wav_path.name}",
                "sequence": sequence,
                "is_final": False,
                "text": segment,
            }
            if hasattr(gen, "latency_snapshot"):
                payload["latency"] = gen.latency_snapshot()
            await _safe_send(ws, gen, payload)
            _record_latency(
                _GENERATION_LATENCY_SAMPLES,
                total=self._last_generation_ms,
            )
            return True
        except Exception as exc:  # noqa: BLE001
            self.diagnostics.record_elapsed("tts", started, ok=False, error_kind="generation_failed")
            self._last_generation_ms = (time.perf_counter() - started) * 1000
            self._last_error = f"TTS generation failed: {exc}"
            logger.error(
                "[%s/%s] streaming TTS segment %d failed: %s",
                gen.session_id,
                gen.generation_id,
                sequence,
                exc,
            )
            await _safe_send(ws, gen, {
                "type": "error",
                "session_id": gen.session_id,
                "generation_id": gen.generation_id,
                "error": f"TTS generation failed: {exc}",
            })
            return False

    def _record_ready_wait(self, gen: Any, started: float) -> None:
        elapsed_ms = (time.perf_counter() - started) * 1000
        self._last_ready_wait_ms = elapsed_ms
        _record_latency(_READY_WAIT_LATENCY_SAMPLES, total=elapsed_ms)
        if hasattr(gen, "record_duration"):
            gen.record_duration("tts_ready_wait", elapsed_ms)

    def _supports_pcm_streaming(self) -> bool:
        return callable(getattr(self._genie, "tts_async", None))

    async def complete_stream(self, ws: Any, gen: Any, sequence: int) -> None:
        if gen.invalidated or gen.cancel.is_set():
            return
        if hasattr(gen, "mark"):
            gen.mark("tts_completed")
        payload = {
            "type": "tts_complete",
            "session_id": gen.session_id,
            "generation_id": gen.generation_id,
            "sequence": sequence,
            "is_final": True,
        }
        if hasattr(gen, "latency_snapshot"):
            payload["latency"] = gen.latency_snapshot()
        await _safe_send(ws, gen, payload)
