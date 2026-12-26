"""Validation and decoding for persisted voice diagnostic samples."""

from __future__ import annotations

import math
import time
from collections.abc import Mapping
from typing import Any, cast

from .voice_diagnostic_models import (
    _MAX_PERSISTED_LABEL,
    _SAFE_LABEL_RE,
    VoiceComfortScenarioSample,
    VoiceComfortSignalName,
    VoiceComfortSignalSample,
    VoiceComfortSignalSource,
    VoiceDiagnosticSample,
    VoiceEvidenceProvenance,
    _safe_label,
)


class VoiceDiagnosticCodec:
    """Decode untrusted persisted values into validated diagnostic models."""

    @staticmethod
    def _safe_persisted_run_id(value: object) -> str | None:
        if not isinstance(value, str):
            return None
        cleaned = value.strip()
        if not cleaned or len(cleaned) > _MAX_PERSISTED_LABEL or not _SAFE_LABEL_RE.fullmatch(cleaned):
            return None
        return cleaned

    @staticmethod
    def _provenance_from_snapshot(value: object) -> VoiceEvidenceProvenance:
        if not isinstance(value, Mapping):
            return VoiceEvidenceProvenance()
        kind = value.get("kind") if value.get("kind") in {"synthetic_fixture", "real_device"} else "synthetic_fixture"
        string_fields = (
            "machine", "platform", "runtime", "provider", "model",
            "input_device", "output_device", "power_profile", "vad_profile",
        )
        kwargs: dict[str, Any] = {"kind": kind}
        for field_name in string_fields:
            field_value = value.get(field_name)
            safe_value = _safe_label(field_value)
            if safe_value is not None:
                kwargs[field_name] = safe_value
        for field_name in ("sample_rate_hz", "channel_count"):
            field_value = value.get(field_name)
            if isinstance(field_value, int) and not isinstance(field_value, bool) and 1 <= field_value <= 1_000_000:
                kwargs[field_name] = field_value
        for field_name in ("echo_cancellation", "noise_suppression"):
            field_value = value.get(field_name)
            if isinstance(field_value, bool):
                kwargs[field_name] = field_value
        try:
            return VoiceEvidenceProvenance(**kwargs)
        except (TypeError, ValueError):
            return VoiceEvidenceProvenance()

    @classmethod
    def _sample_from_snapshot(cls, value: object, current_run_id: str) -> VoiceDiagnosticSample | None:
        if not isinstance(value, Mapping):
            return None
        stage = value.get("stage")
        latency = value.get("latency_ms")
        safe_stage = _safe_label(stage)
        if safe_stage is None or not isinstance(latency, (int, float)) or isinstance(latency, bool):
            return None
        try:
            recorded_at = value.get("recorded_at", time.time())
            if not isinstance(recorded_at, (int, float)) or isinstance(recorded_at, bool) or not math.isfinite(float(recorded_at)) or not 0 <= float(recorded_at) <= 10**12:
                return None
            recovery_latency = value.get("recovery_latency_ms")
            if recovery_latency is not None and (not isinstance(recovery_latency, (int, float)) or isinstance(recovery_latency, bool)):
                return None
            underruns = value.get("playback_underruns")
            if underruns is not None and (not isinstance(underruns, int) or isinstance(underruns, bool) or underruns < 0 or underruns > 10_000):
                return None
            recovered = value.get("recovered")
            if recovered is not None and not isinstance(recovered, bool):
                return None
            return VoiceDiagnosticSample(
                stage=safe_stage,
                latency_ms=float(latency),
                ok=value.get("ok") is not False,
                provider=_safe_label(value.get("provider")),
                error_kind=_safe_label(value.get("error_kind")),
                request_id=_safe_label(value.get("request_id")),
                run_id=current_run_id,
                provenance=cls._provenance_from_snapshot(value.get("provenance")),
                recovered=recovered,
                recovery_latency_ms=float(recovery_latency) if recovery_latency is not None else None,
                playback_underruns=underruns,
                recorded_at=float(recorded_at),
            )
        except (TypeError, ValueError, OverflowError):
            return None

    @classmethod
    def _comfort_from_snapshot(cls, value: object, current_run_id: str) -> VoiceComfortScenarioSample | None:
        if not isinstance(value, Mapping):
            return None
        scenario = value.get("scenario")
        if not isinstance(scenario, str):
            return None
        kwargs: dict[str, Any] = {"scenario": scenario, "run_id": current_run_id}
        for field_name in ("stop_audio_latency_ms", "interrupt_ack_latency_ms", "first_audio_latency_ms"):
            item = value.get(field_name)
            if item is not None:
                if not isinstance(item, (int, float)) or isinstance(item, bool):
                    return None
                kwargs[field_name] = float(item)
        for field_name in ("false_interruption", "continuous_turn_completed"):
            item = value.get(field_name)
            if item is not None and not isinstance(item, bool):
                return None
            kwargs[field_name] = item
        try:
            return VoiceComfortScenarioSample(**kwargs)
        except (TypeError, ValueError, OverflowError):
            return None

    @classmethod
    def _comfort_signal_from_snapshot(
        cls, value: object, current_run_id: str
    ) -> VoiceComfortSignalSample | None:
        if not isinstance(value, Mapping):
            return None
        signal = value.get("signal")
        source = value.get("source")
        confidence = value.get("confidence")
        if (
            not isinstance(signal, str)
            or not isinstance(source, str)
            or not isinstance(confidence, (int, float))
            or isinstance(confidence, bool)
        ):
            return None
        duration_ms = value.get("duration_ms")
        recorded_at = value.get("recorded_at", time.time())
        if duration_ms is not None and (
            not isinstance(duration_ms, (int, float)) or isinstance(duration_ms, bool)
        ):
            return None
        if not isinstance(recorded_at, (int, float)) or isinstance(recorded_at, bool):
            return None
        typed_signal = cast(VoiceComfortSignalName, signal)
        typed_source = cast(VoiceComfortSignalSource, source)
        try:
            return VoiceComfortSignalSample(
                signal=typed_signal,
                source=typed_source,
                confidence=float(confidence),
                duration_ms=float(duration_ms) if duration_ms is not None else None,
                run_id=current_run_id,
                recorded_at=float(recorded_at),
            )
        except (TypeError, ValueError, OverflowError):
            return None

