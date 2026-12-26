"""Value types and fixed vocabularies for voice diagnostics."""

from __future__ import annotations

import math
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Literal

VoiceStage = Literal[
    "capture",
    "asr",
    "asr_final",
    "llm",
    "first_token",
    "tts",
    "first_audio",
    "interruption",
    "playback",
    "playback_recovery",
    "round_trip",
]
VoiceEvidenceKind = Literal["synthetic_fixture", "real_device"]
VoiceComfortScenarioName = Literal[
    "deliberate_interrupt",
    "hesitation",
    "backchannel",
    "background_speech",
    "empty_asr",
    "first_audio",
]
VoiceComfortSignalName = Literal["hesitation", "backchannel", "background_speech"]
VoiceComfortSignalSource = Literal["provider_vad", "local_vad", "classifier"]

# Behaviour scenarios are the required comfort-coverage set.  ``first_audio``
# is a latency-only sample and must not make coverage appear complete.
VOICE_COMFORT_SCENARIOS: tuple[VoiceComfortScenarioName, ...] = (
    "deliberate_interrupt",
    "hesitation",
    "backchannel",
    "background_speech",
    "empty_asr",
)
VOICE_COMFORT_SAMPLE_SCENARIOS: tuple[VoiceComfortScenarioName, ...] = (
    *VOICE_COMFORT_SCENARIOS,
    "first_audio",
)
VOICE_COMFORT_SIGNALS: tuple[VoiceComfortSignalName, ...] = (
    "hesitation",
    "backchannel",
    "background_speech",
)
VOICE_COMFORT_SIGNAL_SOURCES: tuple[VoiceComfortSignalSource, ...] = (
    "provider_vad",
    "local_vad",
    "classifier",
)

REAL_DEVICE_REQUIRED_STAGES: tuple[str, ...] = (
    "asr_final",
    "first_token",
    "first_audio",
    "interruption",
    "playback_recovery",
)
RECOVERY_REQUIRED_STAGES: tuple[str, ...] = ("interruption", "playback_recovery")
MIN_REAL_DEVICE_SAMPLES_PER_STAGE = 5
_SAFE_LABEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/ -]{0,95}$")
_SECRET_RE = re.compile(r"(?i)(bearer\s+|api[_-]?key\s*[=:]\s*|token\s*[=:]\s*|secret\s*[=:]\s*)")



_SAFE_STATUS_KEYS = frozenset({
    "available",
    "configured",
    "healthy",
    "initialized",
    "ready",
    "streaming",
    "warmup_done",
    "provider",
    "model",
    "error_code",
    "state",
    "status",
})

_SAFE_STATUS_CLOSED_VALUES = frozenset({
    "ok",
    "ready",
    "healthy",
    "degraded",
    "unavailable",
    "configured",
    "not_configured",
    "initializing",
    "error",
    "unknown",
})

def _clean(value: object) -> str | None:
    cleaned = str(value).strip() if value is not None else ""
    return cleaned or None

def _safe_label(value: object) -> str | None:
    cleaned = _clean(value)
    if cleaned is None or len(cleaned) > 96 or _SECRET_RE.search(cleaned) or not _SAFE_LABEL_RE.fullmatch(cleaned):
        return "[redacted]" if cleaned else None
    return cleaned

def _safe_status(value: object, *, depth: int = 0, key: str | None = None) -> object:
    """Project only closed provider status fields; never expose free text."""
    if depth > 3:
        return None
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        cleaned = _clean(value)
        if not cleaned or _SECRET_RE.search(cleaned):
            return None
        if key in {"state", "status"}:
            return cleaned if cleaned in _SAFE_STATUS_CLOSED_VALUES else None
        if key in {"provider", "model", "error_code"} and re.fullmatch(r"[A-Za-z0-9._:-]{1,64}", cleaned):
            return cleaned
        return None
    if isinstance(value, Mapping):
        projected: dict[str, object] = {}
        for raw_key, item in value.items():
            normalized_key = re.sub(r"[^a-z0-9_]", "", str(raw_key).lower())
            if normalized_key not in _SAFE_STATUS_KEYS:
                continue
            projected[normalized_key] = _safe_status(item, depth=depth + 1, key=normalized_key)
            if projected[normalized_key] is None:
                projected.pop(normalized_key)
        return projected
    return None

def _validate_latency(value: float, field_name: str) -> None:
    if not math.isfinite(value) or value < 0:
        raise ValueError(f"{field_name} must be finite and non-negative")
@dataclass(frozen=True)
class VoiceEvidenceProvenance:
    """Reproducibility fields for one fixture or real-device measurement run."""

    kind: VoiceEvidenceKind = "synthetic_fixture"
    machine: str | None = None
    platform: str | None = None
    runtime: str | None = None
    provider: str | None = None
    model: str | None = None
    input_device: str | None = None
    output_device: str | None = None
    power_profile: str | None = None
    sample_rate_hz: int | None = None
    channel_count: int | None = None
    echo_cancellation: bool | None = None
    noise_suppression: bool | None = None
    vad_profile: str | None = None

    def __post_init__(self) -> None:
        if self.kind not in ("synthetic_fixture", "real_device"):
            raise ValueError("unsupported voice evidence kind")
        if self.sample_rate_hz is not None and self.sample_rate_hz < 1:
            raise ValueError("sample_rate_hz must be positive")
        if self.channel_count is not None and self.channel_count < 1:
            raise ValueError("channel_count must be positive")

    def missing_real_device_fields(self) -> tuple[str, ...]:
        if self.kind != "real_device":
            return ()
        required = {
            "machine": self.machine,
            "platform": self.platform,
            "runtime": self.runtime,
            "provider": self.provider,
            "model": self.model,
            "input_device": self.input_device,
            "output_device": self.output_device,
            "power_profile": self.power_profile,
            "sample_rate_hz": self.sample_rate_hz,
            "channel_count": self.channel_count,
            "echo_cancellation": self.echo_cancellation,
            "noise_suppression": self.noise_suppression,
            "vad_profile": self.vad_profile,
        }
        return tuple(
            name
            for name, value in required.items()
            if value is None or (isinstance(value, str) and not value.strip())
        )

    def snapshot(self) -> dict[str, object]:
        safe = _safe_label
        return {
            "kind": self.kind,
            "machine": safe(self.machine),
            "platform": safe(self.platform),
            "runtime": safe(self.runtime),
            "provider": safe(self.provider),
            "model": safe(self.model),
            "input_device": safe(self.input_device),
            "output_device": safe(self.output_device),
            "power_profile": safe(self.power_profile),
            "sample_rate_hz": self.sample_rate_hz,
            "channel_count": self.channel_count,
            "echo_cancellation": self.echo_cancellation,
            "noise_suppression": self.noise_suppression,
            "vad_profile": safe(self.vad_profile),
        }


@dataclass(frozen=True)
class VoiceDiagnosticSample:
    stage: str
    latency_ms: float
    ok: bool = True
    provider: str | None = None
    error_kind: str | None = None
    request_id: str | None = None
    run_id: str | None = None
    provenance: VoiceEvidenceProvenance = field(default_factory=VoiceEvidenceProvenance)
    recovered: bool | None = None
    recovery_latency_ms: float | None = None
    playback_underruns: int | None = None
    recorded_at: float = field(default_factory=time.time)

    def __post_init__(self) -> None:
        if not str(self.stage).strip():
            raise ValueError("stage is required")
        _validate_latency(self.latency_ms, "latency_ms")
        if self.recovery_latency_ms is not None:
            _validate_latency(self.recovery_latency_ms, "recovery_latency_ms")
        if self.playback_underruns is not None and self.playback_underruns < 0:
            raise ValueError("playback_underruns must be non-negative")


@dataclass(frozen=True)
class VoiceComfortScenarioSample:
    """Transcript-free result for one repeatable conversation comfort scenario."""

    scenario: VoiceComfortScenarioName
    stop_audio_latency_ms: float | None = None
    interrupt_ack_latency_ms: float | None = None
    false_interruption: bool = False
    first_audio_latency_ms: float | None = None
    continuous_turn_completed: bool | None = None
    run_id: str | None = None

    def __post_init__(self) -> None:
        if self.scenario not in VOICE_COMFORT_SAMPLE_SCENARIOS:
            raise ValueError("unsupported voice comfort scenario")
        for field_name in (
            "stop_audio_latency_ms",
            "interrupt_ack_latency_ms",
            "first_audio_latency_ms",
        ):
            value = getattr(self, field_name)
            if value is not None:
                _validate_latency(value, field_name)
        if self.scenario == "deliberate_interrupt" and self.false_interruption:
            raise ValueError("a deliberate interruption cannot be marked false")


@dataclass(frozen=True)
class VoiceComfortSignalSample:
    """Transcript/audio-free observation emitted by an explicit VAD/classifier."""

    signal: VoiceComfortSignalName
    source: VoiceComfortSignalSource
    confidence: float
    duration_ms: float | None = None
    run_id: str | None = None
    recorded_at: float = field(default_factory=time.time)

    def __post_init__(self) -> None:
        if self.signal not in VOICE_COMFORT_SIGNALS:
            raise ValueError("unsupported voice comfort signal")
        if self.source not in VOICE_COMFORT_SIGNAL_SOURCES:
            raise ValueError("unsupported voice comfort signal source")
        if not math.isfinite(float(self.confidence)) or not 0 <= float(self.confidence) <= 1:
            raise ValueError("comfort signal confidence must be between 0 and 1")
        if self.duration_ms is not None:
            _validate_latency(float(self.duration_ms), "comfort signal duration_ms")
            if float(self.duration_ms) > 120_000:
                raise ValueError("comfort signal duration_ms is too large")
        if not math.isfinite(float(self.recorded_at)) or not 0 <= float(self.recorded_at) <= 10**12:
            raise ValueError("comfort signal recorded_at is invalid")


class VoiceMeasurementHandle:
    """Opaque capability for recording into one measurement run."""

    __slots__ = ("_run_id", "_token")

    def __init__(self, run_id: str, token: object) -> None:
        self._run_id = run_id
        self._token = token

    @property
    def run_id(self) -> str:
        return self._run_id


DEFAULT_VOICE_LATENCY_BUDGETS_MS: dict[str, float] = {"interruption": 250.0}
DEFAULT_COMFORT_BUDGETS_MS: dict[str, float] = {
    "stop_audio_p95": 250.0,
    "interrupt_ack_p95": 300.0,
    "first_audio_p95": 1000.0,
}
_DIAGNOSTICS_SCHEMA_VERSION = "yuizaki.voice-diagnostics.v1"
_MAX_PERSISTED_LABEL = 96
