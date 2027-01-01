from __future__ import annotations

import importlib
import logging
import os
from collections.abc import Callable
from pathlib import Path
from typing import Protocol, cast

from ..asr import ASRManager
from ..core.paths import data_dir_from_env
from ..llm import LLMClient
from ..ocr import OCRClient
from ..svc import SVCClient
from ..tts import TTSProviderClient, create_tts_client
from .voice_diagnostics import VoiceDiagnostics

_VOICE_DIAGNOSTICS = VoiceDiagnostics(
    persistence_path=data_dir_from_env() / "voice_diagnostics.json",
)


def voice_diagnostics() -> VoiceDiagnostics:
    return _VOICE_DIAGNOSTICS


class LLMServiceConfig(Protocol):
    @property
    def provider(self) -> str: ...
    @property
    def base_url(self) -> str: ...
    @property
    def api_key(self) -> str: ...
    @property
    def model(self) -> str: ...
    @property
    def timeout(self) -> float: ...
    @property
    def vision_enabled(self) -> bool: ...
    @property
    def vision_provider(self) -> str: ...
    @property
    def vision_base_url(self) -> str: ...
    @property
    def vision_api_key(self) -> str: ...
    @property
    def vision_model(self) -> str: ...
    @property
    def vision_timeout(self) -> float: ...
    @property
    def vision_detail(self) -> str: ...


class TTSServiceConfig(Protocol):
    @property
    def response_format(self) -> str: ...
    @property
    def pcm_sample_rate(self) -> int: ...
    @property
    def genie_character(self) -> str: ...
    @property
    def genie_model_dir(self) -> str: ...
    @property
    def language(self) -> str: ...
    @property
    def lang(self) -> str: ...
    @property
    def ref_audio(self) -> str: ...
    @property
    def ref_text(self) -> str: ...
    @property
    def device(self) -> str: ...
    @property
    def quality(self) -> str: ...
    @property
    def split(self) -> str: ...
    @property
    def mode(self) -> str: ...
    @property
    def save_mode(self) -> str: ...
    @property
    def provider(self) -> str: ...
    @property
    def base_url(self) -> str: ...
    @property
    def api_key(self) -> str: ...
    @property
    def model(self) -> str: ...
    @property
    def voice(self) -> str: ...
    @property
    def timeout(self) -> float: ...
    @property
    def audio_cache_dir(self) -> Path: ...


class ASRServiceConfig(Protocol):
    @property
    def provider(self) -> str: ...
    @property
    def base_url(self) -> str: ...
    @property
    def api_key(self) -> str: ...
    @property
    def timeout(self) -> float: ...
    @property
    def sensevoice_model(self) -> str: ...
    @property
    def sensevoice_device(self) -> str: ...
    @property
    def sherpa_model_path(self) -> str: ...
    @property
    def sherpa_tokens_path(self) -> str: ...
    @property
    def sherpa_num_threads(self) -> int: ...
    @property
    def sherpa_provider(self) -> str: ...
    @property
    def vad_threshold(self) -> float: ...
    @property
    def vad_min_silence_ms(self) -> int: ...
    @property
    def asr_partial_every(self) -> int: ...
    @property
    def language(self) -> str: ...


class SVCServiceConfig(Protocol):
    @property
    def provider(self) -> str: ...
    @property
    def base_url(self) -> str: ...
    @property
    def speaker_id(self) -> int: ...
    @property
    def pitch(self) -> int: ...
    @property
    def timeout(self) -> float: ...


class ServiceConfig(Protocol):
    @property
    def llm(self) -> LLMServiceConfig: ...
    @property
    def tts(self) -> TTSServiceConfig: ...
    @property
    def asr(self) -> ASRServiceConfig: ...
    @property
    def svc(self) -> SVCServiceConfig: ...


class SenseVoiceRuntimeClient(Protocol):
    async def disconnect(self) -> None: ...


class RuntimeContextInjector(Protocol):
    def inject_runtime_context(
        self,
        *,
        db_repo: object,
        relationship_event_writer: object,
        relationship_history_provider: object,
        relationship_summary_provider: object,
    ) -> None: ...


class DatabaseRepositoryFactory(Protocol):
    def __call__(self) -> object: ...


RelationshipMemoryWriter = Callable[[dict[str, object]], object | None]
RelationshipHistoryProvider = Callable[[], object]
RelationshipSummaryProvider = Callable[[], object]


def _database_repository_factory() -> DatabaseRepositoryFactory:
    database_module = importlib.import_module("database")
    repository_factory = cast(object, database_module.DatabaseRepository)
    return cast(DatabaseRepositoryFactory, repository_factory)


async def initialize_llm(service_config: ServiceConfig, logger: logging.Logger) -> LLMClient:
    client = LLMClient(
        service_config.llm.base_url,
        service_config.llm.api_key,
        service_config.llm.model,
        service_config.llm.timeout,
        provider=service_config.llm.provider,
        diagnostics=_VOICE_DIAGNOSTICS,
    )
    client.configure_fallbacks(
        profiles=getattr(service_config.llm, "profiles", {}),
        profile_ids=getattr(service_config.llm, "fallback_profile_ids", []),
        active_profile_id=getattr(service_config.llm, "profile_id", ""),
        request_max_retries=getattr(service_config.llm, "request_max_retries", 0),
    )
    await client.connect()
    logger.info("LLM client initialized")
    return client


async def initialize_vision_llm(service_config: ServiceConfig, logger: logging.Logger) -> LLMClient | None:
    llm = service_config.llm
    if not llm.vision_enabled or not llm.vision_base_url.strip() or not llm.vision_model.strip():
        logger.info("Dedicated vision LLM disabled or incomplete")
        return None
    client = LLMClient(
        llm.vision_base_url,
        llm.vision_api_key,
        llm.vision_model,
        llm.vision_timeout,
        provider=llm.vision_provider,
        image_detail=llm.vision_detail,
        diagnostics=_VOICE_DIAGNOSTICS,
    )
    await client.connect()
    logger.info("Vision LLM client initialized (provider=%s, model=%s)", llm.vision_provider, llm.vision_model)
    return client


async def cleanup_llm(client: LLMClient | None) -> None:
    if client is not None:
        await client.disconnect()


async def initialize_tts(service_config: ServiceConfig, logger: logging.Logger) -> TTSProviderClient:
    client = create_tts_client(
        provider=service_config.tts.provider,
        base_url=service_config.tts.base_url,
        api_key=service_config.tts.api_key,
        model=service_config.tts.model,
        voice=service_config.tts.voice,
        timeout=service_config.tts.timeout,
        response_format=service_config.tts.response_format,
        pcm_sample_rate=service_config.tts.pcm_sample_rate,
        genie_character=service_config.tts.genie_character,
        genie_model_dir=service_config.tts.genie_model_dir or None,
        language=service_config.tts.lang,
        ref_audio=service_config.tts.ref_audio,
        ref_text=service_config.tts.ref_text,
        device=service_config.tts.device,
        quality=service_config.tts.quality,
        split=service_config.tts.split,
        mode=service_config.tts.mode,
        save_mode=service_config.tts.save_mode,
        audio_cache_dir=service_config.tts.audio_cache_dir,
        diagnostics=_VOICE_DIAGNOSTICS,
    )
    startup_mode = _tts_startup_mode()
    warmup_enabled = _tts_warmup_enabled()
    if startup_mode == "blocking":
        await client.connect()
        if warmup_enabled:
            await client.warmup()
    elif startup_mode == "background":
        await client.connect(background=True)
        if warmup_enabled:
            await client.warmup(background=True)
    if client.is_enabled:
        logger.info("TTS client initialized (provider=%s)", service_config.tts.provider)
    elif client.is_warming_up:
        logger.info("TTS client warming in background (provider=%s)", service_config.tts.provider)
    elif startup_mode == "lazy":
        logger.info("TTS client configured for lazy loading (provider=%s)", service_config.tts.provider)
    else:
        logger.warning("TTS client not available (provider=%s)", service_config.tts.provider)
    return client


async def cleanup_tts(client: TTSProviderClient | None) -> None:
    if client is not None:
        await client.disconnect()


def _tts_startup_mode() -> str:
    mode = os.getenv("TTS_STARTUP_MODE", "lazy").strip().lower()
    if mode in {"blocking", "eager", "foreground", "sync"}:
        return "blocking"
    if mode in {"background", "warmup", "preload"}:
        return "background"
    return "lazy"


def _tts_warmup_enabled() -> bool:
    value = os.getenv("TTS_WARMUP_ENABLED", "0").strip().lower()
    return value not in {"0", "false", "no", "off", "disabled"}


async def initialize_asr(service_config: ServiceConfig, logger: logging.Logger) -> ASRManager | None:
    try:
        from ..asr.sensevoice import SenseVoiceClient
        from ..asr.sensevoice_service import SenseVoiceServiceClient
        from ..asr.sensevoice_sherpa import (
            SherpaOnnxOnlineClient,
            SherpaOnnxSenseVoiceClient,
        )

        provider = service_config.asr.provider.strip().lower()
        if provider in {"disabled", "none", "off"}:
            logger.info("ASR disabled by provider=%s", provider)
            return None

        final_client = None
        if provider in {"sensevoice-service", "funasr-service", "openai-compatible"}:
            sensevoice_client = SenseVoiceServiceClient(
                model=service_config.asr.sensevoice_model,
                base_url=service_config.asr.base_url,
                api_key=service_config.asr.api_key,
                timeout=service_config.asr.timeout,
            )
        elif provider == "sherpa-onnx-online":
            sensevoice_client = SherpaOnnxOnlineClient(
                model_path=service_config.asr.sherpa_model_path,
                tokens_path=service_config.asr.sherpa_tokens_path,
                num_threads=service_config.asr.sherpa_num_threads,
                provider=service_config.asr.sherpa_provider,
                language=service_config.asr.language,
            )
        elif provider == "sherpa-onnx":
            sensevoice_client = SherpaOnnxSenseVoiceClient(
                model_path=service_config.asr.sherpa_model_path,
                tokens_path=service_config.asr.sherpa_tokens_path,
                num_threads=service_config.asr.sherpa_num_threads,
                provider=service_config.asr.sherpa_provider,
                language=service_config.asr.language,
            )
        else:
            sensevoice_client = SenseVoiceClient(
                model=service_config.asr.sensevoice_model,
                device=service_config.asr.sensevoice_device,
            )
        await sensevoice_client.connect()
        if not sensevoice_client.is_available:
            logger.info("ASR client not available; voice input disabled")
            return None

        if provider == "sherpa-onnx-online":
            candidate = SherpaOnnxSenseVoiceClient(
                num_threads=service_config.asr.sherpa_num_threads,
                provider=service_config.asr.sherpa_provider,
                language=service_config.asr.language,
            )
            await candidate.connect()
            if candidate.is_available:
                final_client = candidate
                logger.info("SenseVoice final ASR initialized for streaming refinement")
            else:
                logger.info("SenseVoice final ASR unavailable; using streaming final results")

        manager = ASRManager(
            sensevoice_client,
            service_config.asr.vad_threshold,
            service_config.asr.vad_min_silence_ms,
            service_config.asr.asr_partial_every,
            service_config.asr.language,
            diagnostics=_VOICE_DIAGNOSTICS,
            final_client=final_client,
        )
        logger.info("ASR manager initialized (provider=%s)", provider or "sensevoice-local")
        return manager
    except ImportError:
        logger.warning("ASR dependencies not available")
    except Exception:
        logger.exception("ASR init failed; continuing without ASR")
    return None


async def cleanup_asr(manager: ASRManager | None) -> None:
    if manager is None:
        return
    clients = (
        cast(SenseVoiceRuntimeClient | None, getattr(manager, "sensevoice_client", None)),
        cast(SenseVoiceRuntimeClient | None, getattr(manager, "final_client", None)),
    )
    disconnected: set[int] = set()
    for client in clients:
        if client is None or id(client) in disconnected:
            continue
        disconnected.add(id(client))
        await client.disconnect()


async def initialize_svc(service_config: ServiceConfig, logger: logging.Logger) -> SVCClient:
    client = SVCClient(
        provider=service_config.svc.provider,
        base_url=service_config.svc.base_url,
        speaker_id=service_config.svc.speaker_id,
        pitch=service_config.svc.pitch,
        timeout=service_config.svc.timeout,
        audio_cache_dir=service_config.tts.audio_cache_dir,
    )
    await client.connect()
    if client.is_available:
        logger.info("SVC client initialized")
    else:
        logger.info("SVC client not available; voice conversion disabled")
    return client


async def cleanup_svc(client: SVCClient | None) -> None:
    if client is not None:
        await client.disconnect()


async def initialize_ocr(logger: logging.Logger) -> OCRClient:
    client = OCRClient()
    logger.info("OCR client registered for on-demand initialization")
    return client


async def cleanup_ocr(client: OCRClient | None) -> None:
    if client is not None:
        await client.disconnect()


def initialize_database(
    sio_server: object,
    relationship_event_writer: RelationshipMemoryWriter,
    relationship_history_provider: RelationshipHistoryProvider,
    relationship_summary_provider: RelationshipSummaryProvider,
    logger: logging.Logger,
) -> object:
    repository = _database_repository_factory()()
    runtime_context_injector = cast(RuntimeContextInjector, sio_server)
    runtime_context_injector.inject_runtime_context(
        db_repo=repository,
        relationship_event_writer=relationship_event_writer,
        relationship_history_provider=relationship_history_provider,
        relationship_summary_provider=relationship_summary_provider,
    )
    logger.info("Database initialized")
    return repository
