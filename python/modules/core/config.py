"""
Configuration management for Yuizaki backend.
Loads from environment variables with sensible defaults.
"""

import os
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from .paths import (
    BACKEND_ROOT,
    DEFAULT_AUDIO_CACHE_DIR,
    DEFAULT_GENIE_DATA_DIR,
    audio_cache_dir_from_env,
    data_dir_from_env,
    genie_character_root,
    genie_data_dir_from_env,
)

DEFAULT_TTS_LANG = "ja"
DEFAULT_LLM_CONTEXT_MAX_TOKENS = 500_000
DEFAULT_LLM_MAX_OUTPUT_TOKENS = 16_384
DEFAULT_LLM_TEMPERATURE = 1.0
DEFAULT_LLM_TOP_P = 1.0
DEFAULT_LLM_TOP_K = 0
DEFAULT_LLM_MIN_P = 0.0
DEFAULT_LLM_FREQUENCY_PENALTY = 0.0
DEFAULT_LLM_PRESENCE_PENALTY = 0.0
DEFAULT_LLM_REPETITION_PENALTY = 1.0
DEFAULT_LLM_TIMEOUT_SECONDS = 120.0
DEFAULT_GENIE_CHARACTER = "普拉琪娜_e15_e8_correct_sampling_v2"
DEFAULT_GENIE_MODEL_DIR = ""
LEGACY_BUILTIN_GENIE_MODEL_DIR = "CharacterModels/v2ProPlus/普拉琪娜_e15_e8_correct_sampling_v2"
DEFAULT_GENIE_REF_AUDIO = "CharacterModels/v2ProPlus/普拉琪娜_e15_e8_correct_sampling_v2/prompt_wav/もうこんなひどいことさせないからね.wav"
DEFAULT_GENIE_REF_TEXT = "もうこんなひどいことさせないからね"
DEFAULT_EMBEDDING_MODEL = "Qwen/Qwen3-Embedding-0.6B"
DEFAULT_QDRANT_DOCKER_IMAGE = "qdrant/qdrant:v1.18.3"
DEFAULT_QDRANT_DOCKER_CONTAINER = "yuizaki-qdrant"
DEFAULT_QDRANT_DOCKER_VOLUME = "yuizaki-qdrant-storage"
DEFAULT_MEMORY_SQLITE_PATH = data_dir_from_env() / "memory.db"


def normalize_genie_model_dir(value: str | None, *, character: str = "") -> str:
    normalized = str(value or "").strip().replace("\\", "/")
    if normalized == LEGACY_BUILTIN_GENIE_MODEL_DIR:
        return ""
    if not normalized:
        return ""

    # Older automatic discovery offered the shared cache as a character model.
    # Recover only that known bad path, without touching valid custom paths.
    role = character.strip()
    if role and role not in {".", ".."} and not any(c in role for c in "/\\:\0"):
        configured = os.path.normcase(os.path.normpath(BACKEND_ROOT / normalized))
        shared = {os.path.normcase(os.path.normpath(path)) for path in (DEFAULT_GENIE_DATA_DIR, genie_data_dir_from_env())}
        if configured in shared:
            model_dir = genie_character_root() / role / "tts_models"
            if model_dir.is_dir():
                return model_dir.as_posix()
    return normalized


def normalize_qdrant_docker_image(value: str | None) -> str:
    """Reject the mutable Qdrant ``latest`` tag in favor of the pinned baseline."""
    image = str(value or "").strip()
    if not image or image.lower() in {"latest", "qdrant/qdrant", "qdrant/qdrant:latest"}:
        return DEFAULT_QDRANT_DOCKER_IMAGE
    return image


def _env_bool(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "y", "on"}


class LLMConfig(BaseModel):
    """LLM service configuration."""
    model_config = ConfigDict(arbitrary_types_allowed=True)

    provider: str = Field(default="custom")
    base_url: str = Field(default="")
    api_key: str = Field(default="")
    model: str = Field(default="")
    timeout: float = Field(default=DEFAULT_LLM_TIMEOUT_SECONDS)
    context_max_tokens: int = Field(default=DEFAULT_LLM_CONTEXT_MAX_TOKENS)
    default_max_output_tokens: int = Field(default=DEFAULT_LLM_MAX_OUTPUT_TOKENS)
    temperature: float = Field(default=DEFAULT_LLM_TEMPERATURE)
    top_p: float = Field(default=DEFAULT_LLM_TOP_P)
    top_k: int = Field(default=DEFAULT_LLM_TOP_K)
    min_p: float = Field(default=DEFAULT_LLM_MIN_P)
    frequency_penalty: float = Field(default=DEFAULT_LLM_FREQUENCY_PENALTY)
    presence_penalty: float = Field(default=DEFAULT_LLM_PRESENCE_PENALTY)
    repetition_penalty: float = Field(default=DEFAULT_LLM_REPETITION_PENALTY)
    profile_id: str = ""
    profiles: dict[str, dict[str, Any]] = Field(default_factory=dict)
    fallback_profile_ids: list[str] = Field(default_factory=list)
    request_max_retries: int = 0
    vision_enabled: bool = Field(default=False)
    vision_provider: str = Field(default="custom")
    vision_base_url: str = Field(default="")
    vision_api_key: str = Field(default="")
    vision_model: str = Field(default="")
    vision_timeout: float = Field(default=30.0)
    vision_detail: str = Field(default="low")


class TTSConfig(BaseModel):
    """TTS service configuration."""
    model_config = ConfigDict(arbitrary_types_allowed=True)

    genie_character: str = Field(default=DEFAULT_GENIE_CHARACTER)
    genie_model_dir: str = Field(default=DEFAULT_GENIE_MODEL_DIR)
    ref_audio: str = Field(default=DEFAULT_GENIE_REF_AUDIO)
    ref_text: str = Field(default=DEFAULT_GENIE_REF_TEXT)
    lang: str = Field(default=DEFAULT_TTS_LANG)
    device: str = Field(default="cpu")
    quality: str = Field(default="质量优先")
    split: str = Field(default="智能切分")
    mode: str = Field(default="串行推理")
    save_mode: str = Field(default="禁用自动保存")
    provider: str = Field(default="genie-tts")
    base_url: str = Field(default="")
    api_key: str = Field(default="")
    model: str = Field(default="tts-1")
    voice: str = Field(default="alloy")
    timeout: float = Field(default=60.0)
    response_format: Literal["wav", "pcm"] = Field(default="wav")
    pcm_sample_rate: int = Field(default=24000, ge=8000, le=192000)
    audio_cache_dir: Path = Field(default=DEFAULT_AUDIO_CACHE_DIR)


class ASRConfig(BaseModel):
    """ASR (Automatic Speech Recognition) configuration."""
    model_config = ConfigDict(arbitrary_types_allowed=True)

    # Offline Sherpa SenseVoice is the stable local default. Streaming Sherpa
    # remains available as an explicit opt-in when its Zipformer resources are
    # installed and the paths are kept separate from SenseVoice resources.
    provider: str = Field(default="sherpa-onnx")
    base_url: str = Field(default="")
    api_key: str = Field(default="")
    timeout: float = Field(default=60.0)
    sensevoice_model: str = Field(default="iic/SenseVoiceSmall")
    sensevoice_device: str = Field(default="cpu")
    sherpa_model_path: str = Field(default="")
    sherpa_tokens_path: str = Field(default="")
    sherpa_num_threads: int = Field(default=2)
    sherpa_provider: str = Field(default="cpu")
    language: str = Field(default="zh")
    vad_threshold: float = Field(default=0.5)
    vad_min_silence_ms: int = Field(default=300)
    asr_partial_every: int = Field(default=15)


class SVCConfig(BaseModel):
    """SVC (Singing Voice Conversion) configuration."""
    model_config = ConfigDict(arbitrary_types_allowed=True)

    provider: str = Field(default="soulx-service")
    base_url: str = Field(default="")
    speaker_id: int = Field(default=0)
    pitch: int = Field(default=0)
    timeout: float = Field(default=120.0)


class CacheConfig(BaseModel):
    """Cache and cleanup configuration."""
    model_config = ConfigDict(arbitrary_types_allowed=True)

    max_age: int = Field(default=1800)
    janitor_interval: int = Field(default=600)


class SummaryConfig(BaseModel):
    """Summary governance configuration."""
    model_config = ConfigDict(arbitrary_types_allowed=True)

    trigger_messages: int = Field(default=24)
    keep_recent_messages: int = Field(default=8)
    item_max_chars: int = Field(default=140)
    rewrite_interval_messages: int = Field(default=6)
    quality_scorer_mode: str = Field(default="rule")
    quality_score_cooldown_seconds: int = Field(default=300)
    quality_score_budget_per_hour: int = Field(default=20)


class MemoryConfig(BaseModel):
    """Memory / RAG backend configuration."""
    model_config = ConfigDict(arbitrary_types_allowed=True)

    backend: str = Field(default="sqlite")
    sqlite_path: str = Field(default=str(DEFAULT_MEMORY_SQLITE_PATH))
    qdrant_url: str = Field(default="")
    qdrant_api_key: str = Field(default="")
    qdrant_collection: str = Field(default="memories")
    qdrant_timeout: float = Field(default=10.0)
    qdrant_auto_start: bool = Field(default=False)
    qdrant_docker_image: str = Field(default=DEFAULT_QDRANT_DOCKER_IMAGE)
    qdrant_docker_container: str = Field(default=DEFAULT_QDRANT_DOCKER_CONTAINER)
    qdrant_docker_volume: str = Field(default=DEFAULT_QDRANT_DOCKER_VOLUME)
    embedding_model: str = Field(default=DEFAULT_EMBEDDING_MODEL)
    reranker_enabled: bool = Field(default=False)
    reranker_model: str = Field(default="BAAI/bge-reranker-v2-m3")
    reranker_candidate_count: int = Field(default=32)


class AppConfig(BaseModel):
    """Main application configuration."""
    model_config = ConfigDict(arbitrary_types_allowed=True)

    llm: LLMConfig = Field(default_factory=LLMConfig)
    tts: TTSConfig = Field(default_factory=TTSConfig)
    asr: ASRConfig = Field(default_factory=ASRConfig)
    svc: SVCConfig = Field(default_factory=SVCConfig)
    cache: CacheConfig = Field(default_factory=CacheConfig)
    summary: SummaryConfig = Field(default_factory=SummaryConfig)
    memory: MemoryConfig = Field(default_factory=MemoryConfig)


def public_config_snapshot(value: AppConfig) -> dict[str, object]:
    payload = value.model_dump(mode="json")
    secret_fields = {
        "llm": ("api_key", "vision_api_key"),
        "asr": ("api_key",),
        "tts": ("api_key",),
        "memory": ("qdrant_api_key",),
    }
    for section_name, fields in secret_fields.items():
        section = payload.get(section_name)
        if not isinstance(section, dict):
            continue
        for field_name in fields:
            section[f"{field_name}_configured"] = bool(section.pop(field_name, ""))
    llm = payload.get("llm")
    if isinstance(llm, dict):
        for profile in llm.get("profiles", {}).values():
            if isinstance(profile, dict):
                profile["api_key_configured"] = bool(profile.pop("api_key", ""))
    return payload


def _load_config_from_env() -> AppConfig:
    """Load configuration from environment variables."""
    memory_backend = os.getenv("MEMORY_BACKEND", "sqlite").strip().lower()
    return AppConfig(
        llm=LLMConfig(
            provider=os.getenv("LLM_PROVIDER", "custom").strip().lower(),
            base_url=os.getenv("LLM_BASE_URL", "").rstrip("/"),
            api_key=os.getenv("LLM_API_KEY", ""),
            model=os.getenv("LLM_MODEL", ""),
            timeout=float(os.getenv("LLM_TIMEOUT", str(DEFAULT_LLM_TIMEOUT_SECONDS))),
            context_max_tokens=int(os.getenv("LLM_CONTEXT_MAX_TOKENS", str(DEFAULT_LLM_CONTEXT_MAX_TOKENS))),
            default_max_output_tokens=int(os.getenv("LLM_DEFAULT_MAX_OUTPUT_TOKENS", str(DEFAULT_LLM_MAX_OUTPUT_TOKENS))),
            temperature=float(os.getenv("LLM_TEMPERATURE", str(DEFAULT_LLM_TEMPERATURE))),
            top_p=float(os.getenv("LLM_TOP_P", str(DEFAULT_LLM_TOP_P))),
            top_k=int(os.getenv("LLM_TOP_K", str(DEFAULT_LLM_TOP_K))),
            min_p=float(os.getenv("LLM_MIN_P", str(DEFAULT_LLM_MIN_P))),
            frequency_penalty=float(os.getenv("LLM_FREQUENCY_PENALTY", str(DEFAULT_LLM_FREQUENCY_PENALTY))),
            presence_penalty=float(os.getenv("LLM_PRESENCE_PENALTY", str(DEFAULT_LLM_PRESENCE_PENALTY))),
            repetition_penalty=float(os.getenv("LLM_REPETITION_PENALTY", str(DEFAULT_LLM_REPETITION_PENALTY))),
            vision_enabled=_env_bool("VISION_LLM_ENABLED", False),
            vision_provider=os.getenv("VISION_LLM_PROVIDER", "custom").strip().lower(),
            vision_base_url=os.getenv("VISION_LLM_BASE_URL", "").rstrip("/"),
            vision_api_key=os.getenv("VISION_LLM_API_KEY", ""),
            vision_model=os.getenv("VISION_LLM_MODEL", ""),
            vision_timeout=float(os.getenv("VISION_LLM_TIMEOUT", "30")),
            vision_detail=os.getenv("VISION_LLM_DETAIL", "low").strip().lower() or "low",
        ),
        tts=TTSConfig(
            genie_character=os.getenv("TTS_GENIE_CHARACTER", DEFAULT_GENIE_CHARACTER),
            genie_model_dir=normalize_genie_model_dir(os.getenv("TTS_GENIE_MODEL_DIR", DEFAULT_GENIE_MODEL_DIR)),
            ref_audio=os.getenv("TTS_REF_AUDIO", DEFAULT_GENIE_REF_AUDIO),
            ref_text=os.getenv("TTS_REF_TEXT", DEFAULT_GENIE_REF_TEXT),
            lang=os.getenv("TTS_LANG", DEFAULT_TTS_LANG),
            device=os.getenv("TTS_DEVICE", "cpu"),
            quality=os.getenv("TTS_QUALITY", "质量优先"),
            split=os.getenv("TTS_SPLIT", "智能切分"),
            mode=os.getenv("TTS_MODE", "串行推理"),
            save_mode=os.getenv("TTS_SAVE_MODE", "禁用自动保存"),
            provider=os.getenv("TTS_PROVIDER", "genie-tts"),
            base_url=os.getenv("TTS_BASE_URL", "").rstrip("/"),
            api_key=os.getenv("TTS_API_KEY", ""),
            model=os.getenv("TTS_MODEL", "tts-1"),
            voice=os.getenv("TTS_VOICE", "alloy"),
            timeout=float(os.getenv("TTS_TIMEOUT", "60")),
            response_format=os.getenv("TTS_RESPONSE_FORMAT", "wav"),
            pcm_sample_rate=int(os.getenv("TTS_PCM_SAMPLE_RATE", "24000")),
            audio_cache_dir=audio_cache_dir_from_env(),
        ),
        asr=ASRConfig(
            provider=os.getenv("ASR_PROVIDER", "sherpa-onnx").strip().lower(),
            base_url=os.getenv("ASR_BASE_URL", "").rstrip("/"),
            api_key=os.getenv("ASR_API_KEY", ""),
            timeout=float(os.getenv("ASR_TIMEOUT", "60")),
            sensevoice_model=os.getenv("SENSEVOICE_MODEL", "iic/SenseVoiceSmall"),
            sensevoice_device=os.getenv("SENSEVOICE_DEVICE", "cpu"),
            sherpa_model_path=os.getenv("SHERPA_ONNX_MODEL_PATH", ""),
            sherpa_tokens_path=os.getenv("SHERPA_ONNX_TOKENS_PATH", ""),
            sherpa_num_threads=int(os.getenv("SHERPA_ONNX_NUM_THREADS", "2")),
            sherpa_provider=os.getenv("SHERPA_ONNX_PROVIDER", "cpu").strip().lower(),
            language=os.getenv("ASR_LANGUAGE", "zh"),
            vad_threshold=float(os.getenv("VAD_THRESHOLD", "0.5")),
            vad_min_silence_ms=int(os.getenv("VAD_MIN_SILENCE_MS", "300")),
            asr_partial_every=int(os.getenv("ASR_PARTIAL_EVERY", "15")),
        ),
        svc=SVCConfig(
            provider=os.getenv("SVC_PROVIDER", "soulx-service").strip().lower(),
            base_url=os.getenv("SVC_BASE_URL", "").rstrip("/"),
            speaker_id=int(os.getenv("SVC_SPEAKER_ID", "0")),
            pitch=int(os.getenv("SVC_PITCH", "0")),
            timeout=float(os.getenv("SVC_TIMEOUT", "120")),
        ),
        cache=CacheConfig(
            max_age=int(os.getenv("CACHE_MAX_AGE", "1800")),
            janitor_interval=int(os.getenv("CACHE_JANITOR_INTERVAL", "600")),
        ),
        summary=SummaryConfig(
            trigger_messages=int(os.getenv("SUMMARY_TRIGGER_MESSAGES", "24")),
            keep_recent_messages=int(os.getenv("SUMMARY_KEEP_RECENT_MESSAGES", "8")),
            item_max_chars=int(os.getenv("SUMMARY_ITEM_MAX_CHARS", "140")),
            rewrite_interval_messages=int(os.getenv("SUMMARY_REWRITE_INTERVAL_MESSAGES", "6")),
            quality_scorer_mode=os.getenv("SUMMARY_QUALITY_SCORER_MODE", "rule").strip().lower(),
            quality_score_cooldown_seconds=int(os.getenv("SUMMARY_QUALITY_SCORE_COOLDOWN_SECONDS", "300")),
            quality_score_budget_per_hour=int(os.getenv("SUMMARY_QUALITY_SCORE_BUDGET_PER_HOUR", "20")),
        ),
        memory=MemoryConfig(
            backend=memory_backend,
            sqlite_path=os.getenv("MEMORY_SQLITE_PATH", str(DEFAULT_MEMORY_SQLITE_PATH)).strip() or str(DEFAULT_MEMORY_SQLITE_PATH),
            qdrant_url=os.getenv("QDRANT_URL", "").rstrip("/"),
            qdrant_api_key=os.getenv("QDRANT_API_KEY", "").strip(),
            qdrant_collection=os.getenv("QDRANT_COLLECTION", "memories").strip() or "memories",
            qdrant_timeout=float(os.getenv("QDRANT_TIMEOUT", "10")),
            qdrant_auto_start=_env_bool("QDRANT_AUTO_START", memory_backend == "qdrant"),
            qdrant_docker_image=normalize_qdrant_docker_image(os.getenv("QDRANT_DOCKER_IMAGE", DEFAULT_QDRANT_DOCKER_IMAGE)),
            qdrant_docker_container=os.getenv("QDRANT_DOCKER_CONTAINER", DEFAULT_QDRANT_DOCKER_CONTAINER).strip() or DEFAULT_QDRANT_DOCKER_CONTAINER,
            qdrant_docker_volume=os.getenv("QDRANT_DOCKER_VOLUME", DEFAULT_QDRANT_DOCKER_VOLUME).strip() or DEFAULT_QDRANT_DOCKER_VOLUME,
            embedding_model=os.getenv("EMBEDDING_MODEL", DEFAULT_EMBEDDING_MODEL).strip() or DEFAULT_EMBEDDING_MODEL,
            reranker_enabled=_env_bool("MEMORY_RERANKER_ENABLED", False),
            reranker_model=os.getenv("MEMORY_RERANKER_MODEL", "BAAI/bge-reranker-v2-m3").strip() or "BAAI/bge-reranker-v2-m3",
            reranker_candidate_count=max(5, min(100, int(os.getenv("MEMORY_RERANKER_CANDIDATES", "32")))),
        ),
    )


# Global config instance
config = _load_config_from_env()
