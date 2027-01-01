"""HTTP SenseVoice service client and endpoint discovery helpers."""

from __future__ import annotations

import asyncio
import io
import logging
import os
import socket
import wave
from typing import Any
from urllib.parse import urlparse

import httpx
import numpy as np

logger = logging.getLogger("yuizaki.asr.sensevoice")
_SENSEVOICE_SERVICE_DEFAULT_BASE_URLS = (
    "http://127.0.0.1:8899/v1",
    "http://localhost:8899/v1",
)
_SENSEVOICE_SERVICE_TCP_PROBE_TIMEOUT = 0.2
_SENSEVOICE_SERVICE_PROBE_TIMEOUT = 0.75
_SAMPLE_RATE = 16_000


def _audio_to_wav_bytes(audio: np.ndarray) -> bytes:
    clipped = np.clip(audio, -1.0, 1.0)
    pcm16 = (clipped * 32767.0).astype(np.int16)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(_SAMPLE_RATE)
        wav.writeframes(pcm16.tobytes())
    return buffer.getvalue()


def _is_loopback_host(host: str | None) -> bool:
    if not host:
        return False
    host = host.strip().lower()
    return host == "localhost" or host == "::1" or host.startswith("127.")


def _normalize_service_base_url(value: str) -> str:
    cleaned = value.strip().rstrip("/")
    if not cleaned:
        return ""
    if "://" not in cleaned:
        cleaned = f"http://{cleaned}"
    return cleaned if cleaned.endswith("/v1") else f"{cleaned}/v1"


def _env_service_base_urls() -> list[str]:
    raw_values: list[str] = []
    for env_key in ("YUIZAKI_ASR_BASE_URL", "ASR_BASE_URL", "YUIZAKI_SENSEVOICE_BASE_URL"):
        raw_values.extend(value.strip() for value in os.getenv(env_key, "").split(",") if value.strip())
    return _unique_service_base_urls(raw_values)


def _unique_service_base_urls(raw_values: list[str]) -> list[str]:
    candidates: list[str] = []
    seen: set[str] = set()
    for raw_value in raw_values:
        candidate = _normalize_service_base_url(raw_value)
        if candidate and candidate not in seen:
            candidates.append(candidate)
            seen.add(candidate)
    return candidates


def _candidate_service_base_urls() -> list[str]:
    raw_values: list[str] = []
    raw_values.extend(_env_service_base_urls())
    raw_values.extend([
        *_SENSEVOICE_SERVICE_DEFAULT_BASE_URLS,
    ])
    return _unique_service_base_urls(raw_values)


def _loopback_port_available(base_url: str) -> bool:
    parsed = urlparse(base_url)
    host = parsed.hostname
    if not _is_loopback_host(host):
        return True
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        with socket.create_connection((host, port), timeout=_SENSEVOICE_SERVICE_TCP_PROBE_TIMEOUT):
            return True
    except OSError:
        return False


def resolve_sensevoice_service_base_url(configured_base_url: str = "") -> str:
    configured = _normalize_service_base_url(configured_base_url)
    if configured:
        return configured
    env_candidates = _env_service_base_urls()
    if env_candidates:
        return env_candidates[0]
    candidates = _candidate_service_base_urls()
    for candidate in candidates:
        if _loopback_port_available(candidate):
            logger.info("Auto-detected local SenseVoice service at %s", candidate)
            return candidate
    return ""


class SenseVoiceServiceClient:
    """OpenAI-compatible SenseVoice/FunASR HTTP client.

    The heavy FunASR, ModelScope, PyTorch, and CUDA stack lives in a separate
    service. This client keeps Yuizaki's default backend environment light.
    """

    def __init__(
        self,
        model: str = "sensevoice",
        base_url: str = "",
        api_key: str = "",
        timeout: float = 60.0,
    ) -> None:
        self._model_name = model or "sensevoice"
        self._base_url = resolve_sensevoice_service_base_url(base_url)
        self._api_key = api_key
        self._timeout = timeout
        self._model: Any = None
        self._available = False

    async def connect(self) -> None:
        self._model = self
        if not self._base_url:
            self._available = False
            logger.warning("SenseVoice service URL is empty; ASR disabled")
            return

        try:
            await asyncio.to_thread(self._probe_service)
        except ConnectionError as exc:
            self._model = None
            self._available = False
            logger.info("SenseVoice service unavailable at %s: %s", self._base_url, exc)
            return
        except Exception as exc:  # noqa: BLE001
            self._model = None
            self._available = False
            logger.warning("SenseVoice service unavailable at %s: %s", self._base_url, exc)
            return

        self._available = True
        logger.info("SenseVoice service configured endpoint=%s model=%s", self._transcription_url(), self._model_name)

    async def disconnect(self) -> None:
        self._model = None
        self._available = False
        logger.info("SenseVoice service disconnected")

    @property
    def is_available(self) -> bool:
        return self._available and self._model is self

    def generate(
        self,
        *,
        input: np.ndarray,
        language: str = "auto",
        use_itn: bool = True,
        batch_size_s: int = 60,
        **_kwargs: object,
    ) -> list[dict[str, object]]:
        if not self.is_available:
            raise RuntimeError("SenseVoice service not configured")
        if input.size == 0:
            return []

        wav_bytes = _audio_to_wav_bytes(input)
        headers = {"Authorization": f"Bearer {self._api_key}"} if self._api_key else {}
        data: dict[str, object] = {
            "model": self._model_name,
            "response_format": "verbose_json",
            "language": language,
            "use_itn": str(bool(use_itn)).lower(),
            "batch_size_s": str(batch_size_s),
        }
        files = {"file": ("audio.wav", wav_bytes, "audio/wav")}

        with httpx.Client(timeout=self._timeout, trust_env=False) as client:
            response = client.post(self._transcription_url(), data=data, files=files, headers=headers)
            response.raise_for_status()
            payload = response.json()

        if isinstance(payload, list):
            return [dict(item) for item in payload if isinstance(item, dict)]
        if not isinstance(payload, dict):
            return []

        segments = payload.get("segments")
        if isinstance(segments, list) and segments:
            normalized: list[dict[str, object]] = []
            for item in segments:
                if isinstance(item, dict):
                    normalized.append(
                        {
                            "text": str(item.get("text", "")),
                            "lang": str(item.get("language") or item.get("lang") or language or "auto"),
                            "emo": str(item.get("emotion") or item.get("emo") or ""),
                            "timestamp": [item.get("start"), item.get("end")] if "start" in item or "end" in item else item.get("timestamp", []),
                        }
                    )
            if normalized:
                return normalized

        text = str(payload.get("text", "")).strip()
        return [{
            "text": text,
            "lang": str(payload.get("language") or payload.get("lang") or language or "auto"),
            "emo": str(payload.get("emotion") or payload.get("emo") or ""),
            "timestamp": payload.get("timestamp", []),
        }] if text else []

    async def transcribe(self, audio: np.ndarray) -> dict[str, object]:
        try:
            result = await asyncio.to_thread(self.generate, input=audio, language="auto")
        except Exception as exc:  # noqa: BLE001
            logger.error("SenseVoice service transcription error: %s", exc)
            return {"status": "error", "error": str(exc)}
        if not result:
            return {"status": "ok", "text": "", "language": "auto", "emotion": "", "segments": []}
        text = " ".join(str(item.get("text", "")) for item in result if item.get("text")).strip()
        return {
            "status": "ok",
            "text": text,
            "language": str(result[0].get("lang", "auto")),
            "emotion": str(result[0].get("emo", "")),
            "segments": [
                {
                    "text": str(item.get("text", "")),
                    "language": str(item.get("lang", "auto")),
                    "emotion": str(item.get("emo", "")),
                    "timestamp": item.get("timestamp", []),
                }
                for item in result
            ],
        }

    def _transcription_url(self) -> str:
        base = self._base_url.rstrip("/")
        if base.endswith(("/v1/audio/transcriptions", "/audio/transcriptions")):
            return base
        if base.endswith("/v1"):
            return f"{base}/audio/transcriptions"
        return f"{base}/v1/audio/transcriptions"

    def _models_url(self) -> str:
        base = self._base_url.rstrip("/")
        for suffix in ("/v1/audio/transcriptions", "/audio/transcriptions"):
            if base.endswith(suffix):
                return f"{base[: -len(suffix)]}/v1/models"
        if base.endswith("/v1"):
            return f"{base}/models"
        return f"{base}/v1/models"

    def _probe_service(self) -> None:
        self._probe_loopback_port()
        headers = {"Authorization": f"Bearer {self._api_key}"} if self._api_key else {}
        probe_timeout = min(max(self._timeout, 0.25), _SENSEVOICE_SERVICE_PROBE_TIMEOUT)
        with httpx.Client(timeout=probe_timeout, trust_env=False) as client:
            response = client.get(self._models_url(), headers=headers)
        if response.status_code in {401, 403} or response.status_code >= 500:
            response.raise_for_status()

    def _probe_loopback_port(self) -> None:
        parsed = urlparse(self._base_url)
        host = parsed.hostname
        if not _is_loopback_host(host):
            return
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        try:
            with socket.create_connection((host, port), timeout=_SENSEVOICE_SERVICE_TCP_PROBE_TIMEOUT):
                return
        except OSError as exc:
            raise ConnectionError(f"local SenseVoice service is not listening on {host}:{port}") from exc
