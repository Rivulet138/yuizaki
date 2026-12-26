"""
TTS (Text-to-Speech) synthesis module.
Uses Genie-TTS for voice generation.
"""

from __future__ import annotations

import asyncio
import logging
import tempfile
import time
from pathlib import Path
from typing import Any

from modules.core.config import normalize_genie_model_dir
from modules.core.paths import DEFAULT_AUDIO_CACHE_DIR, resolve_optional_backend_path
from modules.system.voice_diagnostics import VoiceDiagnostics
from modules.tts.capabilities import (
    TTSAlignmentMode,
    TTSOutputTransport,
    resolve_tts_provider_capabilities,
)
from modules.tts.genie_runtime import (
    generate_wav as _generate_wav,
    resolve_genie_character as _resolve_genie_character,
    test_text_for_language as _test_text_for_language,
)
from modules.tts.inference import (
    GENIE_PCM_SAMPLE_RATE,
    TTSInferenceMixin,
    _safe_send,
)
from modules.tts.latency_metrics import (
    _CANCEL_LATENCY_SAMPLES,
    _GENERATION_LATENCY_SAMPLES,
    _LOAD_LATENCY_SAMPLES,
    _READY_WAIT_LATENCY_SAMPLES,
    _WARMUP_LATENCY_SAMPLES,
    _latency_summary,
    _record_latency,
    _round_ms,
)
from modules.tts.text_processing import (
    StreamingSentenceBuffer as StreamingSentenceBuffer,
)
from modules.tts.text_processing import (
    _detect_text_language as _detect_text_language,
)
from modules.tts.text_processing import (
    _normalize_genie_language,
    _split_sentence_enabled,
)
from modules.tts.text_processing import (
    _resolve_utterance_language as _resolve_utterance_language,
)
from modules.tts.text_processing import (
    _split_tts_segments as _split_tts_segments,
)

logger = logging.getLogger("yuizaki.tts")



class TTSClient(TTSInferenceMixin):
    """Genie-TTS voice synthesis client.

    Loads a predefined or custom character via the ``genie_tts`` library
    and generates WAV audio files stored in ``audio_cache_dir``.
    """

    def __init__(
        self,
        genie_character: str = "",
        genie_model_dir: str | None = None,
        language: str = "zh",
        ref_audio: str = "",
        ref_text: str = "",
        device: str = "cpu",
        quality: str = "质量优先",
        split: str = "智能切分",
        mode: str = "串行推理",
        save_mode: str = "禁用自动保存",
        audio_cache_dir: Path = DEFAULT_AUDIO_CACHE_DIR,
        diagnostics: VoiceDiagnostics | None = None,
    ) -> None:
        self._character = genie_character.strip()
        resolved_model_dir = resolve_optional_backend_path(normalize_genie_model_dir(genie_model_dir))
        self._model_dir = str(resolved_model_dir) if resolved_model_dir else None
        self._configured_language = (language or "").strip().lower() or "ja"
        self._language = _normalize_genie_language(language)
        resolved_ref_audio = resolve_optional_backend_path(ref_audio)
        self._ref_audio = str(resolved_ref_audio) if resolved_ref_audio else ""
        self._ref_text = ref_text.strip()
        self._device = device.strip().lower() or "cpu"
        self._quality = quality.strip() or "质量优先"
        self._split = split.strip() or "智能切分"
        self._mode = mode.strip() or "串行推理"
        self._save_mode = save_mode.strip() or "禁用自动保存"
        self._split_sentence = _split_sentence_enabled(self._split)
        self.audio_cache_dir = audio_cache_dir
        self.diagnostics = diagnostics or VoiceDiagnostics()
        self._genie: Any = None
        self._available = False
        self._load_lock = asyncio.Lock()
        self._warmup_lock = asyncio.Lock()
        self._inference_lock = asyncio.Lock()
        self._cancel_lock = asyncio.Lock()
        self._load_task: asyncio.Task[None] | None = None
        self._warmup_task: asyncio.Task[bool] | None = None
        self._active_inference_task: asyncio.Task[Any] | None = None
        self._warmup_done = False
        self._last_load_ms: float | None = None
        self._last_load_queue_ms: float | None = None
        self._last_load_model_ms: float | None = None
        self._last_warmup_ms: float | None = None
        self._last_warmup_queue_ms: float | None = None
        self._last_warmup_inference_ms: float | None = None
        self._last_ready_wait_ms: float | None = None
        self._last_generation_ms: float | None = None
        self._last_cancel_ms: float | None = None
        self._cancel_count = 0
        self._last_error: str | None = None
        self._observed_alignment: TTSAlignmentMode = "none"
        self._observed_visemes: set[str] = set()

    async def connect(self, *, background: bool = False) -> None:
        if background:
            if self._load_task is None or self._load_task.done():
                self._load_task = asyncio.create_task(self._connect_foreground())
                logger.info("TTS client load started in background (Genie-TTS, character=%s)", self._character)
            return
        await self.ensure_ready()

    async def ensure_ready(self) -> bool:
        if self._available:
            return True

        if self._load_task is not None:
            await self._load_task
            if self._load_task.done():
                self._load_task = None
            return self._available

        async with self._load_lock:
            if self._available:
                return True
            await self._connect_foreground()
            return self._available

    @property
    def is_warming_up(self) -> bool:
        return _task_running(self._load_task) or _task_running(self._warmup_task)

    async def warmup(self, *, background: bool = False, force: bool = False) -> bool:
        if self._warmup_done and not force:
            return True

        if self._warmup_task is not None and self._warmup_task.done():
            self._warmup_task = None

        if self._warmup_task is not None:
            if background:
                return True
            return await self._warmup_task

        if background:
            self._warmup_task = asyncio.create_task(self._warmup_foreground(force=force))
            logger.info("TTS inference warmup queued (Genie-TTS, character=%s)", self._character)
            return True

        return await self._warmup_foreground(force=force)

    def status_snapshot(self) -> dict[str, Any]:
        loading = _task_running(self._load_task)
        inference_warming = _task_running(self._warmup_task)
        supports_pcm_streaming = self._supports_pcm_streaming()
        streaming_transport: TTSOutputTransport = "pcm_s16le" if supports_pcm_streaming else "wav"
        capability_transport: TTSOutputTransport = (
            streaming_transport if self._genie is not None else "unavailable"
        )
        if self._last_error:
            message = self._last_error
        elif loading:
            message = "TTS model loading"
        elif inference_warming:
            message = "TTS inference warming"
        elif self._warmup_done:
            message = "TTS ready and warmed"
        elif self._available:
            message = "TTS model loaded"
        else:
            message = "TTS cold"

        return {
            "provider": "genie-tts",
            "available": self._available,
            "loading": loading,
            "warming_up": loading or inference_warming,
            "warmup_running": inference_warming,
            "warmup_done": self._warmup_done,
            "inference_running": _task_running(self._active_inference_task),
            "character": self._character,
            "language": self._language,
            "configured_language": self._configured_language,
            "device": self._device,
            "quality": self._quality,
            "split": self._split,
            "mode": self._mode,
            "save_mode": self._save_mode,
            "split_sentence": self._split_sentence,
            "streaming_transport": streaming_transport,
            "streaming_sample_rate": GENIE_PCM_SAMPLE_RATE if supports_pcm_streaming else None,
            "capabilities": resolve_tts_provider_capabilities(
                "genie-tts",
                output_transport=capability_transport,
                alignment=self._observed_alignment,
                observed_visemes=self._observed_visemes,
            ),
            "last_load_ms": _round_ms(self._last_load_ms),
            "last_load_queue_ms": _round_ms(self._last_load_queue_ms),
            "last_load_model_ms": _round_ms(self._last_load_model_ms),
            "load_latency_summary": _latency_summary(_LOAD_LATENCY_SAMPLES),
            "last_warmup_ms": _round_ms(self._last_warmup_ms),
            "last_warmup_queue_ms": _round_ms(self._last_warmup_queue_ms),
            "last_warmup_inference_ms": _round_ms(self._last_warmup_inference_ms),
            "warmup_latency_summary": _latency_summary(_WARMUP_LATENCY_SAMPLES),
            "last_ready_wait_ms": _round_ms(self._last_ready_wait_ms),
            "ready_wait_latency_summary": _latency_summary(_READY_WAIT_LATENCY_SAMPLES)["total"],
            "last_generation_ms": _round_ms(self._last_generation_ms),
            "generation_latency_summary": _latency_summary(_GENERATION_LATENCY_SAMPLES)["total"],
            "last_cancel_ms": _round_ms(self._last_cancel_ms),
            "cancel_latency_summary": _latency_summary(_CANCEL_LATENCY_SAMPLES)["total"],
            "cancel_count": self._cancel_count,
            "last_error": self._last_error,
            "voice_diagnostics": self.diagnostics.snapshot(),
            "message": message,
        }

    async def _connect_foreground(self) -> None:
        started = time.perf_counter()
        operation_timing: dict[str, float] = {}
        connected = False
        self._last_error = None
        self._last_load_queue_ms = None
        self._last_load_model_ms = None
        try:
            genie_tts = await self._run_serialized_blocking_call(
                self._load_genie,
                operation_timing=operation_timing,
                task_name=f"genie-tts-load-{id(self)}",
            )
            self._genie = genie_tts
            self._available = True
            connected = True
        except ImportError:
            self._available = False
            self._last_error = "genie-tts not installed"
            logger.warning(
                "genie-tts not installed; TTS disabled. "
                "Install with: pip install genie-tts"
            )
        except Exception as exc:
            self._available = False
            self._last_error = str(exc)
            logger.error("Genie-TTS init failed: %s", exc)
        finally:
            self._last_load_ms = (time.perf_counter() - started) * 1000
            self._last_load_queue_ms = operation_timing.get("queue_ms")
            self._last_load_model_ms = operation_timing.get("operation_ms")

        if connected:
            _record_latency(
                _LOAD_LATENCY_SAMPLES,
                total=self._last_load_ms,
                queue=self._last_load_queue_ms,
                model=self._last_load_model_ms,
            )
            logger.info(
                "TTS client connected (Genie-TTS, character=%s lang=%s device=%s quality=%s split=%s mode=%s save_mode=%s load=%.1fms queue=%.1fms model=%.1fms)",
                self._character,
                self._language,
                self._device,
                self._quality,
                self._split,
                self._mode,
                self._save_mode,
                self._last_load_ms,
                self._last_load_queue_ms or 0.0,
                self._last_load_model_ms or 0.0,
            )

    async def _warmup_foreground(self, *, force: bool = False) -> bool:
        async with self._warmup_lock:
            if self._warmup_done and not force:
                return True

            started = time.perf_counter()
            self._last_warmup_queue_ms = None
            self._last_warmup_inference_ms = None
            if not await self.ensure_ready():
                self._last_warmup_ms = (time.perf_counter() - started) * 1000
                self._last_error = self._last_error or "TTS client not initialized (genie-tts not available)"
                return False

            warmup_path = Path(tempfile.gettempdir()) / f"yuizaki_tts_warmup_{id(self)}.wav"
            operation_timing: dict[str, float] = {}
            try:
                async with self._inference_lock:
                    await self._run_serialized_blocking_call(
                        _generate_wav,
                        self._genie,
                        self._character,
                        _test_text_for_language(self._language),
                        str(warmup_path),
                        self._split_sentence,
                        self._language,
                        cancellable=True,
                        operation_timing=operation_timing,
                        task_name=f"genie-tts-warmup-{id(self)}",
                    )
                self._last_warmup_queue_ms = operation_timing.get("queue_ms")
                self._last_warmup_inference_ms = operation_timing.get("operation_ms")
                self._last_warmup_ms = (time.perf_counter() - started) * 1000
                self._warmup_done = True
                self._last_error = None
                _record_latency(
                    _WARMUP_LATENCY_SAMPLES,
                    total=self._last_warmup_ms,
                    queue=self._last_warmup_queue_ms,
                    inference=self._last_warmup_inference_ms,
                )
                logger.info(
                    "TTS inference warmup completed (Genie-TTS, character=%s total=%.1fms queue=%.1fms inference=%.1fms)",
                    self._character,
                    self._last_warmup_ms,
                    self._last_warmup_queue_ms or 0,
                    self._last_warmup_inference_ms or 0,
                )
                return True
            except (OSError, RuntimeError, TypeError, ValueError) as exc:
                self._last_warmup_ms = (time.perf_counter() - started) * 1000
                self._warmup_done = False
                self._last_error = f"Genie-TTS warmup failed: {exc}"
                logger.warning("TTS inference warmup failed: %s", exc)
                return False
            finally:
                self._last_warmup_queue_ms = operation_timing.get("queue_ms")
                self._last_warmup_inference_ms = operation_timing.get("operation_ms")
                warmup_path.unlink(missing_ok=True)

    def _load_genie(self) -> Any:
        import os

        default_genie_dir = str(Path(__file__).resolve().parents[2] / ".cache" / "GenieData" / "GenieData")
        os.environ.setdefault("GENIE_DATA_DIR", default_genie_dir)

        import genie_tts  # type: ignore[import-untyped]

        clear_reference_audio_cache = getattr(genie_tts, "clear_reference_audio_cache", None)
        if callable(clear_reference_audio_cache):
            clear_reference_audio_cache()

        character = _resolve_genie_character(
            requested_character=self._character,
            model_dir=self._model_dir,
            language=self._language,
        )
        self._character = character

        if self._model_dir:
            genie_tts.load_character(
                character_name=character,
                onnx_model_dir=self._model_dir,
                language=self._language,
            )
        else:
            genie_tts.load_predefined_character(character)

        if self._ref_audio or self._ref_text:
            if not self._ref_audio or not self._ref_text:
                raise ValueError("Both TTS ref_audio and ref_text are required for Genie-TTS reference audio")
            if not Path(self._ref_audio).exists():
                raise FileNotFoundError(f"TTS reference audio not found: {self._ref_audio}")
            genie_tts.set_reference_audio(
                self._character,
                self._ref_audio,
                self._ref_text,
                language=self._language,
            )

        return genie_tts

    async def disconnect(self) -> None:
        await self._stop_active_inference()
        if self._load_task is not None and not self._load_task.done():
            self._load_task.cancel()
            try:
                await self._load_task
            except asyncio.CancelledError:
                pass
        if self._warmup_task is not None and not self._warmup_task.done():
            self._warmup_task.cancel()
            try:
                await self._warmup_task
            except asyncio.CancelledError:
                pass
        self._load_task = None
        self._warmup_task = None
        self._active_inference_task = None
        self._genie = None
        self._available = False
        self._warmup_done = False
        self._observed_alignment = "none"
        self._observed_visemes.clear()
        logger.info("TTS client disconnected")

    @property
    def is_enabled(self) -> bool:
        return self._available

    async def synthesize(self, ws: Any, gen: Any) -> None:
        raw_text = getattr(gen, "full_text", "")
        text = raw_text.strip() if isinstance(raw_text, str) else ""
        if text:
            await self._synthesize_text(ws, gen, text)

    async def _synthesize_text(self, ws: Any, gen: Any, text: str) -> None:
        ready_started = time.perf_counter()
        if hasattr(gen, "mark"):
            gen.mark("tts_requested")
        if not await self.ensure_ready() or gen.invalidated or gen.cancel.is_set():
            return
        self._record_ready_wait(gen, ready_started)
        sid = gen.session_id
        gid = gen.generation_id
        self.audio_cache_dir.mkdir(parents=True, exist_ok=True)
        generation_started = time.perf_counter()
        try:
            wav_path = self.audio_cache_dir / f"{gid}.wav"
            language = _resolve_utterance_language(text, self._configured_language, self._language)
            await self._run_cancellable_inference(gen, text, wav_path, language)
            if gen.invalidated or gen.cancel.is_set():
                return
            if hasattr(gen, "mark"):
                gen.mark("tts_first_chunk")
                gen.mark("tts_first_audio_ready")
                gen.mark("tts_completed")
            self.diagnostics.record_elapsed("first_audio", generation_started)
            self._last_generation_ms = (time.perf_counter() - generation_started) * 1000
            self._last_error = None
            _record_latency(_GENERATION_LATENCY_SAMPLES, total=self._last_generation_ms)
            payload = {
                "type": "tts_audio",
                "session_id": sid,
                "generation_id": gid,
                "audio_url": f"/audio/{wav_path.name}",
                "sequence": 0,
                "is_final": True,
                "text": text,
            }
            if hasattr(gen, "latency_snapshot"):
                payload["latency"] = gen.latency_snapshot()
            await _safe_send(ws, gen, payload)
        except Exception as exc:
            self.diagnostics.record_elapsed("tts", generation_started, ok=False, error_kind="generation_failed")
            self._last_generation_ms = (time.perf_counter() - generation_started) * 1000
            self._last_error = f"TTS generation failed: {exc}"
            logger.error("[%s/%s] TTS generation failed: %s", sid, gid, exc)
            await _safe_send(ws, gen, {
                "type": "error",
                "session_id": sid,
                "generation_id": gid,
                "error": f"TTS generation failed: {exc}",
            })
            return

    async def synthesize_stream_segment(self, ws: Any, gen: Any, text: str, sequence: int) -> bool:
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
        utterance_language = _resolve_utterance_language(
            segment,
            self._configured_language,
            self._language,
        )
        started = time.perf_counter()
        try:
            if self._supports_pcm_streaming():
                generated = await self._run_cancellable_pcm_inference(
                    ws,
                    gen,
                    segment,
                    sequence,
                    utterance_language,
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
        except Exception as exc:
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

    async def test_connection(self) -> dict[str, Any]:
        ok = await self.warmup(force=True)
        if ok:
            return {
                "ok": True,
                "message": "Genie-TTS connection OK",
                "runtime": self.status_snapshot(),
            }
        return {
            "ok": False,
            "message": self._last_error or "Genie-TTS test failed",
            "runtime": self.status_snapshot(),
        }



def _task_running(task: asyncio.Task[Any] | None) -> bool:
    return task is not None and not task.done()
