"""Session-scoped voice activity detection and SenseVoice state."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

import numpy as np

logger = logging.getLogger("yuizaki.state.asr")


class ASRPipeline:
    """Per-session VAD segmentation + SenseVoice transcription.

    Audio contract
    ──────────────
    • Sample rate : 16 000 Hz
    • Format      : mono PCM-16 (signed int16, little-endian)
    • Chunk size  : exactly 512 samples = 1 024 bytes  (32 ms)
    """

    SAMPLE_RATE = 16_000
    CHUNK_SAMPLES = 512  # 32 ms at 16 kHz
    _BASE_ENERGY_THRESHOLD = 0.005
    _CHUNK_DURATION_MS = 32
    _START_CONFIRM_FRAMES = 3
    _REAL_START_CONFIRM_FRAMES = 6

    def __init__(
        self,
        sensevoice_model: Any,
        vad_threshold: float = 0.5,
        vad_min_silence_ms: int = 300,
        asr_partial_every: int = 15,
    ) -> None:
        self._sv = sensevoice_model
        self._vad_threshold = vad_threshold
        self._vad_min_silence_ms = vad_min_silence_ms
        self._buffer: list[np.ndarray] = []
        self.is_speaking: bool = False
        self._chunk_count: int = 0
        self.transcribe_task: asyncio.Task[None] | None = None
        self._asr_partial_every = max(1, int(asr_partial_every))
        self._next_partial_chunk = self._asr_partial_every
        self._silence_frames: int = 0
        self._noise_floor: float = self._BASE_ENERGY_THRESHOLD / 5
        self._pre_roll: list[np.ndarray] = []
        self._speech_candidate: list[np.ndarray] = []
        self._speech_candidate_started_monotonic: float | None = None
        self._speech_started_monotonic: float | None = None
        self._timings_ms: dict[str, float] = {}
        self._last_energy_threshold = self._BASE_ENERGY_THRESHOLD
        self._pause_ema_ms: float = 0.0
        self._speech_frames: int = 0
        self._real_start_emitted: bool = False

    def _mark(self, stage: str) -> float | None:
        if self._speech_started_monotonic is None:
            return None
        elapsed_ms = max(0.0, (time.perf_counter() - self._speech_started_monotonic) * 1000)
        self._timings_ms.setdefault(stage, elapsed_ms)
        return self._timings_ms[stage]

    def mark(self, stage: str) -> float | None:
        return self._mark(stage)

    def latency_snapshot(self) -> dict[str, Any]:
        stages = {key: round(value, 1) for key, value in self._timings_ms.items()}
        endpoint_ms = stages.get("endpoint_detected")
        if endpoint_ms is not None and "speech_end" not in stages:
            stages["speech_end"] = round(
                max(0.0, endpoint_ms - self._adaptive_endpoint_silence_ms()),
                1,
            )
        return {
            "kind": "asr",
            "stages": stages,
            "total_ms": round(max(stages.values(), default=0.0), 1),
            "energy_threshold": round(self._last_energy_threshold, 6),
            "noise_floor": round(self._noise_floor, 6),
            "endpoint_silence_ms": self._adaptive_endpoint_silence_ms(),
            "observed_pause_ms": round(self._pause_ema_ms, 1),
        }

    @property
    def start_confirmation_ms(self) -> int:
        return self._START_CONFIRM_FRAMES * self._CHUNK_DURATION_MS

    @property
    def real_start_confirmation_ms(self) -> int:
        return self._REAL_START_CONFIRM_FRAMES * self._CHUNK_DURATION_MS

    def _energy_threshold(self) -> float:
        configured = self._BASE_ENERGY_THRESHOLD * max(0.2, self._vad_threshold / 0.5)
        adaptive = self._noise_floor * 2.8
        self._last_energy_threshold = max(configured, adaptive)
        return self._last_energy_threshold

    def _adaptive_endpoint_silence_ms(self) -> int:
        configured = max(160, min(1200, int(self._vad_min_silence_ms)))
        utterance_ms = len(self._buffer) * self._CHUNK_DURATION_MS
        if utterance_ms >= 2500:
            baseline = 224
        elif utterance_ms >= 900:
            baseline = 288
        else:
            baseline = 352
        if self._pause_ema_ms <= 0:
            return min(configured, baseline)
        learned = int(np.ceil((self._pause_ema_ms + 96) / self._CHUNK_DURATION_MS)) * self._CHUNK_DURATION_MS
        return min(configured, max(baseline, learned))

    def _record_recovered_pause(self) -> None:
        if self._silence_frames <= 0:
            return
        pause_ms = self._silence_frames * self._CHUNK_DURATION_MS
        if self._pause_ema_ms <= 0:
            self._pause_ema_ms = float(pause_ms)
        else:
            self._pause_ema_ms = (self._pause_ema_ms * 0.7) + (pause_ms * 0.3)

    def _partial_interval_chunks(self) -> int:
        utterance_ms = len(self._buffer) * self._CHUNK_DURATION_MS
        if utterance_ms >= 4000:
            return self._asr_partial_every * 3
        if utterance_ms >= 1200:
            return self._asr_partial_every * 2
        return self._asr_partial_every

    def feed_chunk(self, pcm16_bytes: bytes) -> str | None:
        if not pcm16_bytes:
            return None

        audio_i16 = np.frombuffer(pcm16_bytes, dtype=np.int16).copy()
        audio_f32 = audio_i16.astype(np.float32) / 32768.0
        energy = float(np.sqrt(np.mean(audio_f32 ** 2)))
        energy_threshold = self._energy_threshold()

        if energy > energy_threshold:
            if self.is_speaking:
                self._record_recovered_pause()
            self._silence_frames = 0
            if not self.is_speaking:
                if not self._speech_candidate:
                    self._speech_candidate_started_monotonic = time.perf_counter()
                self._speech_candidate.append(audio_f32)
                if len(self._speech_candidate) < self._START_CONFIRM_FRAMES:
                    return None
                self.is_speaking = True
                self._speech_started_monotonic = self._speech_candidate_started_monotonic or time.perf_counter()
                self._timings_ms = {"speech_started": 0.0}
                self._mark("vad_start_confirmed")
                self._speech_frames = len(self._speech_candidate)
                self._real_start_emitted = False
                self._buffer = [*self._pre_roll, *self._speech_candidate]
                self._pre_roll.clear()
                self._speech_candidate.clear()
                self._speech_candidate_started_monotonic = None
                self._chunk_count = self._START_CONFIRM_FRAMES - 1
                self._next_partial_chunk = self._asr_partial_every
                return "vad_start"
            self._buffer.append(audio_f32)
            self._chunk_count += 1
            self._speech_frames += 1
            if not self._real_start_emitted and self._speech_frames >= self._REAL_START_CONFIRM_FRAMES:
                self._real_start_emitted = True
                self._mark("speech_start_confirmed")
                return "speech_start"
            if self._chunk_count >= self._next_partial_chunk:
                self._next_partial_chunk += self._partial_interval_chunks()
                return "partial"
        else:
            if self.is_speaking:
                self._buffer.append(audio_f32)
                self._silence_frames += 1
                silence_ms = self._silence_frames * self._CHUNK_DURATION_MS
                if silence_ms >= self._adaptive_endpoint_silence_ms():
                    self.is_speaking = False
                    self._mark("endpoint_detected")
                    return "vad_end"
            else:
                if self._speech_candidate:
                    self._pre_roll.extend(self._speech_candidate)
                    self._speech_candidate.clear()
                    self._speech_candidate_started_monotonic = None
                self._noise_floor = (self._noise_floor * 0.94) + (energy * 0.06)
                self._pre_roll.append(audio_f32)
                self._pre_roll = self._pre_roll[-3:]
        return None

    def snapshot_audio(self) -> np.ndarray | None:
        if not self._buffer:
            return None
        return np.concatenate(self._buffer)

    def transcribe_sync(
        self,
        audio: np.ndarray,
        beam_size: int = 5,
        language: str = "auto",
    ) -> str:
        if audio.size < 1600:
            return ""
        try:
            result = self._sv.generate(
                input=audio,
                language=language,
                use_itn=True,
                batch_size_s=60,
            )
            if not result:
                return ""
            texts = [str(item.get("text", "")) for item in result]
            return " ".join(t for t in texts if t).strip()
        except Exception:
            logger.exception("SenseVoice transcribe_sync failed")
            return ""

    def cancel_transcription(self) -> None:
        if self.transcribe_task and not self.transcribe_task.done():
            self.transcribe_task.cancel()
            self.transcribe_task = None

    def reset(self) -> None:
        self._buffer.clear()
        self.is_speaking = False
        self._chunk_count = 0
        self._next_partial_chunk = self._asr_partial_every
        self._silence_frames = 0
        self._pre_roll.clear()
        self._speech_candidate.clear()
        self._speech_candidate_started_monotonic = None
        self._speech_started_monotonic = None
        self._timings_ms = {}
        self._speech_frames = 0
        self._real_start_emitted = False
        self.cancel_transcription()

