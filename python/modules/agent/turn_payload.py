"""Serialization boundaries for turn payloads and process-local recovery state."""
from __future__ import annotations

import math
import secrets
from collections.abc import Mapping
from typing import Any


_PROCESS_RECOVERY_EPOCH = secrets.token_hex(16)


def _persist_recovery_descriptor(
    value: Any, *, process_epoch: str | None = None
) -> dict[str, Any] | None:
    if not isinstance(value, Mapping):
        return None
    descriptor = dict(value)
    if descriptor.get("available") is True:
        # This marker is internal database metadata. It proves only that the
        # in-memory handle belongs to this process; it is never an authority.
        descriptor["_process_epoch"] = process_epoch or _PROCESS_RECOVERY_EPOCH
    return descriptor


def _load_recovery_descriptor(
    value: Any, *, process_epoch: str | None = None
) -> dict[str, Any] | None:
    if not isinstance(value, Mapping):
        return None
    descriptor = {
        str(key): item for key, item in value.items() if str(key) != "_process_epoch"
    }
    if value.get("available") is True and value.get("_process_epoch") != (process_epoch or _PROCESS_RECOVERY_EPOCH):
        stale = {
            key: descriptor[key]
            for key in (
                "scope", "single_use", "failed_step_id", "durable_recovery_id",
                "recovery_schema", "durable_available",
            )
            if key in descriptor
        }
        durable = bool(stale.get("durable_available") and stale.get("durable_recovery_id"))
        return {
            **stale,
            "available": False,
            "action": "resume_read_step" if durable else "inspect_failure",
            "retryable": durable,
            "confirmation_required": not durable,
            "reason": "process_state_missing",
        }
    return descriptor


def _load_persisted_payload(
    value: Any, *, process_epoch: str | None = None
) -> dict[str, Any]:
    """Load a durable event payload while fencing process-local recovery state."""
    payload = dict(value) if isinstance(value, Mapping) else {}
    payload["recovery"] = _load_recovery_descriptor(
        payload.get("recovery"), process_epoch=process_epoch
    )
    return payload


def _intent_envelope_snapshot(value: Any) -> dict[str, Any] | None:
    """Persist only the bounded, non-authoritative intent contract."""
    to_dict = getattr(value, "to_dict", None)
    if callable(to_dict):
        value = to_dict()
    if not isinstance(value, Mapping):
        return None
    try:
        confidence = float(value.get("confidence", 0.0) or 0.0)
    except (TypeError, ValueError, OverflowError):
        confidence = 0.0
    if not math.isfinite(confidence):
        confidence = 0.0
    try:
        expires_at = float(value.get("expiresAt", 0.0) or 0.0)
    except (TypeError, ValueError, OverflowError):
        expires_at = 0.0
    if not math.isfinite(expires_at):
        expires_at = 0.0
    evidence_ids = value.get("evidenceIds")
    if not isinstance(evidence_ids, list):
        evidence_ids = []
    return {
        "schemaVersion": "yuizaki.intent-envelope.v1",
        "intentType": str(value.get("intentType") or "unknown")[:32],
        "normalizedGoal": str(value.get("normalizedGoal") or "")[:2000],
        "confidence": max(0.0, min(1.0, confidence)),
        "evidenceIds": [str(item)[:160] for item in evidence_ids[:16]],
        "requiresConfirmation": bool(value.get("requiresConfirmation", False)),
        "sensitivity": str(value.get("sensitivity") or "normal")[:16],
        "expiresAt": expires_at,
    }

