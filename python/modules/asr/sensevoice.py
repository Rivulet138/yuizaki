"""
SenseVoice ASR module.
Uses Alibaba DAMO SenseVoiceSmall for speech recognition with
built-in VAD, automatic language detection, and emotion recognition.

Replaces the legacy faster-whisper + Silero VAD pipeline.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from pathlib import Path
from typing import Any

import numpy as np

from .sensevoice_service import SenseVoiceServiceClient, resolve_sensevoice_service_base_url
from .sensevoice_sherpa import SherpaOnnxOnlineClient, SherpaOnnxSenseVoiceClient

logger = logging.getLogger("yuizaki.asr.sensevoice")

_SENSEVOICE_MODEL = "iic/SenseVoiceSmall"


def _resolve_modelscope_cache() -> str:
    return os.environ.get(
        "MODELSCOPE_CACHE",
        str(Path(__file__).resolve().parents[2] / ".cache" / "modelscope"),
    )


class SenseVoiceClient:
    """SenseVoiceSmall ASR client.

    Provides:
      - connect() / disconnect() lifecycle
      - is_available property
      - transcribe(audio: np.ndarray) → text + language + emotion
      - Built-in VAD (fsmn-vad) for speech segmentation
    """

    def __init__(self, model: str = _SENSEVOICE_MODEL, device: str = "cpu") -> None:
        self._model_name = model
        self._device = device
        self._model: Any = None
        self._available = False
        self._cache_dir = _resolve_modelscope_cache()
        self._connect_lock = asyncio.Lock()
        self._load_task: asyncio.Task[Any] | None = None
        self._load_waiters = 0
        self._lifecycle_generation = 0

    def _release_completed_load(self, completed: asyncio.Task[Any]) -> None:
        if not completed.done():
            return
        if not completed.cancelled():
            completed.exception()
        if self._load_task is completed and self._load_waiters == 0:
            self._load_task = None

    async def connect(self) -> None:
        """Load SenseVoiceSmall and its built-in VAD model.

        Models download to ``MODELSCOPE_CACHE`` (defaults to
        ``python/.cache/modelscope``) — stored locally inside the
        project; subsequent runs reuse the cached model.
        """
        async with self._connect_lock:
            if self.is_available:
                return
            request_generation = self._lifecycle_generation
            load_task = self._load_task
            if load_task is None:
                try:
                    from funasr import AutoModel  # type: ignore[import-untyped]
                except ImportError:
                    self._available = False
                    logger.warning("FunASR/SenseVoice dependencies not installed; ASR voice input disabled")
                    return

                cache = self._cache_dir
                os.makedirs(cache, exist_ok=True)
                os.environ.setdefault("MODELSCOPE_CACHE", cache)

                logger.info(
                    "Loading SenseVoiceSmall model=%s device=%s cache=%s ...",
                    self._model_name,
                    self._device,
                    cache,
                )
                load_task = asyncio.create_task(
                    asyncio.to_thread(
                        AutoModel,
                        model=self._model_name,
                        vad_model="fsmn-vad",
                        vad_kwargs={"max_single_segment_time": 30000},
                        device=self._device,
                    ),
                    name="sensevoice-model-load",
                )
                load_task.add_done_callback(self._release_completed_load)
                self._load_task = load_task
            self._load_waiters += 1

        try:
            try:
                model = await asyncio.shield(load_task)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                async with self._connect_lock:
                    if request_generation == self._lifecycle_generation:
                        if self._load_task is load_task:
                            self._load_task = None
                        self._available = False
                logger.error("SenseVoiceSmall init failed: %s", exc)
                return

            async with self._connect_lock:
                if request_generation != self._lifecycle_generation or self.is_available:
                    return
                if self._load_task is load_task:
                    self._load_task = None
                self._model = model
                self._available = True
                logger.info("SenseVoiceSmall loaded successfully")
        finally:
            self._load_waiters -= 1
            self._release_completed_load(load_task)

    async def disconnect(self) -> None:
        async with self._connect_lock:
            self._lifecycle_generation += 1
            self._model = None
            self._available = False
        logger.info("SenseVoiceSmall disconnected")

    @property
    def is_available(self) -> bool:
        return self._available and self._model is not None

    async def transcribe(self, audio: np.ndarray) -> dict[str, object]:
        """Recognise speech from a 16 kHz mono float32 numpy array.

        Returns a dict with:

        .. code-block:: json

            {
              "status":    "ok" | "error",
              "text":      "<recognised text>",
              "language":  "zh" | "en" | "ja" | ...,
              "emotion":   "HAPPY" | "SAD" | "ANGRY" | "NEUTRAL" | "",
              "segments":  [ { "text", "language", "emotion", "timestamp" } ]
            }
        """
        if not self.is_available:
            return {"status": "error", "error": "SenseVoice not available"}

        if audio.size == 0:
            return {"status": "ok", "text": "", "language": "zh", "emotion": "", "segments": []}  # type: ignore[typeddict-item]

        try:
            t_start = time.perf_counter()
            result = await asyncio.to_thread(
                self._model.generate,  # type: ignore[union-attr]
                input=audio,
                language="auto",
                use_itn=True,
                batch_size_s=60,
            )
            elapsed_ms = int((time.perf_counter() - t_start) * 1000)

            if not result:
                return {"status": "ok", "text": "", "language": "zh", "emotion": "", "segments": []}  # type: ignore[typeddict-item]

            texts: list[str] = []
            segments: list[dict[str, object]] = []

            for item in result:
                raw_text: str = str(item.get("text", ""))
                lang: str = str(item.get("lang", "zh"))
                emotion: str = str(item.get("emo", ""))

                texts.append(raw_text)
                segments.append(
                    {
                        "text": raw_text,
                        "language": lang,
                        "emotion": emotion,
                        "timestamp": item.get("timestamp", []),
                    }
                )

            full_text = " ".join(t for t in texts if t)
            primary_lang: str = str(segments[0].get("language", "zh"))
            primary_emotion: str = str(segments[0].get("emotion", ""))

            logger.debug(
                "SenseVoice transcribe: %d ms, %d chars, lang=%s emo=%s",
                elapsed_ms,
                len(full_text),
                primary_lang,
                primary_emotion,
            )

            return {
                "status": "ok",
                "text": full_text,
                "language": primary_lang,
                "emotion": primary_emotion,
                "segments": segments,
            }

        except Exception as exc:
            logger.error("SenseVoice transcription error: %s", exc)
            return {"status": "error", "error": str(exc)}
