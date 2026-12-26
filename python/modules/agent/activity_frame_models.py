"""Data models and pure policy helpers for proactive activity frames."""

from __future__ import annotations

import hashlib
import math
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

SOURCE_KIND = "completed_turn_followup"
PROJECTION_VERSION = "activity-frame.v1"
POLICY_VERSION = "proactive-policy.v1"
SCHEMA_VERSION = "yuizaki.activity-frame.v1"
DEFAULT_ACTIVITY_CATEGORY = "general"
_ALLOWED_WORK_STATES = {"unknown", "working", "idle", "meeting", "focus", "away"}
_ALLOWED_BENEFITS = {"continue_task", "check_in", "reminder", "companionship"}
_ALLOWED_INTERRUPT_COSTS = {"low", "medium", "high"}
_FEEDBACK_SCORE_WEIGHTS = {
    "accepted": 1,
    "ignored": -1,
    "cancelled": -1,
    "snoozed": -2,
}
FEEDBACK_LEARNING_WINDOW_SECONDS = 30 * 86400
FEEDBACK_HALF_LIFE_SECONDS = 7 * 86400
# Feedback is a user-behavior signal, not an immutable audit archive. Keep a
# bounded local history while retaining longer than the learning window.
FEEDBACK_RETENTION_SECONDS = 90 * 86400
FEEDBACK_KINDS = {
    "useful",
    "not_useful",
    "too_frequent",
    "wrong_time",
    "never_source",
    # Behavioral outcomes are retained as learner signals. They do not grant
    # authorization and only cancel a still-pending opportunity where noted.
    "accepted",
    "ignored",
    "cancelled",
    "snoozed",
}
BEHAVIOR_FEEDBACK_KINDS = {"accepted", "ignored", "cancelled", "snoozed"}
GATE_ORDER = (
    "global_disabled",
    "source_disabled",
    "user_paused",
    "frame_inactive",
    "dnd",
    "quiet_hours",
    "not_interruptible",
    "context_not_interruptible",
    "cooldown",
    "daily_budget",
    "category_budget",
    "feedback_category_disfavored",
    "duplicate",
)
_SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$")
_WINDOWS_TZDATA_FALLBACKS = {
    "UTC",
    "Etc/UTC",
    "Asia/Shanghai",
    "Asia/Tokyo",
    "America/New_York",
    "Europe/London",
}


def _bounded_id(value: Any, field: str) -> str:
    normalized = str(value or "").strip()
    if not _SAFE_ID.fullmatch(normalized):
        raise ValueError(f"{field} must be a safe identifier of 1-160 characters")
    return normalized


def _feedback_gate(
    kind: str | None,
    created_at: float | None,
    *,
    now: float,
    settings: ProactiveSettings,
) -> str | None:
    """Translate recent negative feedback into a temporary, reversible gate."""
    if not kind or created_at is None:
        return None
    age = max(0.0, now - float(created_at))
    if kind == "too_frequent" and age < max(float(settings.cooldown_seconds), 3600.0):
        return "feedback_too_frequent"
    if kind == "wrong_time" and age < 86400.0:
        return "feedback_wrong_time"
    if kind == "not_useful" and age < max(float(settings.cooldown_seconds), 3600.0):
        return "feedback_not_useful"
    if kind == "ignored" and age < max(float(settings.cooldown_seconds), 900.0):
        return "feedback_ignored"
    if kind == "snoozed" and age < max(float(settings.cooldown_seconds), 1800.0):
        return "feedback_snoozed"
    return None


def deterministic_frame_id(source_kind: str, source_id: str) -> str:
    material = f"{source_kind}\0{source_id}\0{PROJECTION_VERSION}".encode()
    return "af_" + hashlib.sha256(material).hexdigest()


@dataclass(frozen=True)
class ProactiveSettings:
    enabled: bool = False
    completed_turn_followup_enabled: bool = True
    paused: bool = False
    dnd: bool = False
    quiet_hours_enabled: bool = False
    quiet_hours_start: str = "22:00"
    quiet_hours_end: str = "08:00"
    timezone: str = "UTC"
    daily_budget: int = 3
    cooldown_seconds: int = 3600
    retention_days: int = 7
    category_budgets: dict[str, int] = field(default_factory=dict)

    def validate(self) -> ProactiveSettings:
        _parse_hhmm(self.quiet_hours_start)
        _parse_hhmm(self.quiet_hours_end)
        _validate_timezone(self.timezone)
        if not 1 <= self.daily_budget <= 20:
            raise ValueError("dailyBudget must be between 1 and 20")
        if not 0 <= self.cooldown_seconds <= 604800:
            raise ValueError("cooldownSeconds must be between 0 and 604800")
        if not 1 <= self.retention_days <= 90:
            raise ValueError("retentionDays must be between 1 and 90")
        if not isinstance(self.category_budgets, Mapping) or len(self.category_budgets) > 20:
            raise ValueError("categoryBudgets must contain at most 20 entries")
        normalized_categories: dict[str, int] = {}
        for category, budget in self.category_budgets.items():
            safe_category = _bounded_id(category, "categoryBudget category")
            if isinstance(budget, bool) or not isinstance(budget, int) or not 1 <= budget <= 20:
                raise ValueError("categoryBudgets values must be integers between 1 and 20")
            normalized_categories[safe_category] = budget
        object.__setattr__(self, "category_budgets", normalized_categories)
        return self

    def to_api(self) -> dict[str, Any]:
        return {
            "schemaVersion": "yuizaki.proactive-settings.v1",
            "enabled": self.enabled,
            "sourceEnabled": {SOURCE_KIND: self.completed_turn_followup_enabled},
            "paused": self.paused,
            "dnd": self.dnd,
            "quietHours": {
                "enabled": self.quiet_hours_enabled,
                "start": self.quiet_hours_start,
                "end": self.quiet_hours_end,
                "timezone": self.timezone,
            },
            "dailyBudget": self.daily_budget,
            "categoryBudgets": dict(self.category_budgets),
            "cooldownSeconds": self.cooldown_seconds,
            "retentionDays": self.retention_days,
            "policyVersion": POLICY_VERSION,
        }


@dataclass(frozen=True)
class ActivityFrame:
    frame_id: str
    workspace_id: str
    session_id: str
    source_kind: str
    source_id: str
    source_event_id: str
    source_created_at: float
    created_at: float
    expires_at: float
    projection_version: str
    policy_version: str
    signals: Mapping[str, Any]

    @property
    def expired(self) -> bool:
        return time.time() >= self.expires_at

    def to_api(self) -> dict[str, Any]:
        return {
            "schemaVersion": SCHEMA_VERSION,
            "frameId": self.frame_id,
            "workspaceId": self.workspace_id,
            "sessionId": self.session_id,
            "sourceKind": self.source_kind,
            "sourceId": self.source_id,
            "sourceEventId": self.source_event_id,
            "sourceCreatedAt": self.source_created_at,
            "createdAt": self.created_at,
            "expiresAt": self.expires_at,
            "projectionVersion": self.projection_version,
            "policyVersion": self.policy_version,
            "redaction": {
                "version": "activity-frame-redaction.v1",
                "rawContentRetained": False,
                "excluded": [
                    "chat_text",
                    "screenshots",
                    "audio",
                    "credentials",
                    "tool_output",
                ],
            },
            "provenance": {
                "sourceKind": self.source_kind,
                "sourceId": self.source_id,
                "sourceEventId": self.source_event_id,
            },
            "signals": dict(self.signals),
            "authoritative": False,
            "allowedActions": [],
        }


@dataclass(frozen=True)
class PolicyDecision:
    allowed: bool
    reason: str
    evaluated_at: float
    local_date: str
    remaining_budget: int
    category: str = DEFAULT_ACTIVITY_CATEGORY
    remaining_category_budget: int = 0
    preference_score: float = 0.0

    def to_api(self) -> dict[str, Any]:
        return {
            "allowed": self.allowed,
            "reason": self.reason,
            "evaluatedAt": self.evaluated_at,
            "localDate": self.local_date,
            "remainingBudget": self.remaining_budget,
            "category": self.category,
            "remainingCategoryBudget": self.remaining_category_budget,
            "preferenceScore": self.preference_score,
            "gateOrder": list(GATE_ORDER),
            "policyVersion": POLICY_VERSION,
        }


def _parse_hhmm(value: str) -> int:
    try:
        hour_text, minute_text = value.split(":", 1)
        hour, minute = int(hour_text), int(minute_text)
    except (AttributeError, TypeError, ValueError) as exc:
        raise ValueError("quiet hour values must use HH:MM") from exc
    if not (0 <= hour <= 23 and 0 <= minute <= 59) or value != f"{hour:02d}:{minute:02d}":
        raise ValueError("quiet hour values must use HH:MM")
    return hour * 60 + minute


def _validate_timezone(timezone_name: str) -> None:
    try:
        ZoneInfo(timezone_name)
        return
    except ZoneInfoNotFoundError:
        if timezone_name not in _WINDOWS_TZDATA_FALLBACKS:
            raise ValueError("timezone must be a supported IANA timezone") from None


def _nth_weekday(year: int, month: int, weekday: int, occurrence: int) -> datetime:
    first = datetime(year, month, 1, tzinfo=UTC)
    day = 1 + (weekday - first.weekday()) % 7 + (occurrence - 1) * 7
    return datetime(year, month, day, tzinfo=UTC)


def _last_weekday(year: int, month: int, weekday: int) -> datetime:
    if month == 12:
        next_month = datetime(year + 1, 1, 1, tzinfo=UTC)
    else:
        next_month = datetime(year, month + 1, 1, tzinfo=UTC)
    candidate = next_month - timedelta(days=1)
    return candidate - timedelta(days=(candidate.weekday() - weekday) % 7)


def _fallback_offset(now_utc: datetime, timezone_name: str) -> timedelta:
    if timezone_name in {"UTC", "Etc/UTC"}:
        return timedelta(0)
    if timezone_name == "Asia/Shanghai":
        return timedelta(hours=8)
    if timezone_name == "Asia/Tokyo":
        return timedelta(hours=9)
    year = now_utc.year
    if timezone_name == "America/New_York":
        dst_start = _nth_weekday(year, 3, 6, 2) + timedelta(hours=7)
        dst_end = _nth_weekday(year, 11, 6, 1) + timedelta(hours=6)
        return timedelta(hours=-4 if dst_start <= now_utc < dst_end else -5)
    if timezone_name == "Europe/London":
        dst_start = _last_weekday(year, 3, 6) + timedelta(hours=1)
        dst_end = _last_weekday(year, 10, 6) + timedelta(hours=1)
        return timedelta(hours=1 if dst_start <= now_utc < dst_end else 0)
    raise ValueError("timezone must be a supported IANA timezone")


def _local_clock(now: float, timezone_name: str) -> tuple[str, int]:
    utc_value = datetime.fromtimestamp(now, tz=UTC)
    try:
        local = utc_value.astimezone(ZoneInfo(timezone_name))
    except ZoneInfoNotFoundError:
        local = utc_value + _fallback_offset(utc_value, timezone_name)
    return local.date().isoformat(), local.hour * 60 + local.minute


def _in_quiet_hours(settings: ProactiveSettings, minute: int) -> bool:
    if not settings.quiet_hours_enabled:
        return False
    start = _parse_hhmm(settings.quiet_hours_start)
    end = _parse_hhmm(settings.quiet_hours_end)
    if start == end:
        return True
    if start < end:
        return start <= minute < end
    return minute >= start or minute < end


def _activity_category(signals: Mapping[str, Any]) -> str:
    value = str(signals.get("activityCategory") or DEFAULT_ACTIVITY_CATEGORY).strip()
    return value if _SAFE_ID.fullmatch(value) else DEFAULT_ACTIVITY_CATEGORY


def _category_budget(settings: ProactiveSettings, category: str) -> int:
    # An empty map intentionally inherits the global budget for every category.
    return int(settings.category_budgets.get(category, settings.daily_budget))


def _activity_context(payload: Mapping[str, Any]) -> dict[str, Any]:
    """Extract bounded, non-authoritative context for a proactive explanation."""
    raw = payload.get("activity_context")
    if not isinstance(raw, Mapping):
        # Cross-process payloads use both Python's snake_case and the
        # renderer-facing camelCase convention.  Normalize at this boundary
        # so policy never depends on which transport produced the commit.
        raw = payload.get("activityContext")
    if not isinstance(raw, Mapping):
        raw = {}
    try:
        confidence = float(
            raw.get("scene_confidence", raw.get("sceneConfidence", 0.0)) or 0.0
        )
    except (TypeError, ValueError, OverflowError):
        confidence = 0.0
    if not math.isfinite(confidence):
        confidence = 0.0
    work_state = str(
        raw.get("user_work_state", raw.get("userWorkState")) or "unknown"
    ).strip()
    benefit = str(
        raw.get("expected_benefit", raw.get("expectedBenefit")) or "continue_task"
    ).strip()
    interrupt_cost = str(
        raw.get("interrupt_cost", raw.get("interruptCost")) or "low"
    ).strip()
    return {
        "scene_confidence": max(0.0, min(1.0, confidence)),
        "user_work_state": work_state if work_state in _ALLOWED_WORK_STATES else "unknown",
        "expected_benefit": benefit if benefit in _ALLOWED_BENEFITS else "continue_task",
        "interrupt_cost": interrupt_cost if interrupt_cost in _ALLOWED_INTERRUPT_COSTS else "low",
    }


def _context_gate_reason(signals: Mapping[str, Any]) -> str | None:
    """Use high-confidence context only to avoid interrupting focused users."""
    try:
        confidence = float(signals.get("scene_confidence", 0.0) or 0.0)
    except (TypeError, ValueError, OverflowError):
        confidence = 0.0
    state = str(signals.get("user_work_state") or "unknown")
    interrupt_cost = str(signals.get("interrupt_cost") or "low")
    if (
        math.isfinite(confidence)
        and confidence >= 0.7
        and state in {"working", "focus", "meeting"}
        and interrupt_cost in {"medium", "high"}
    ):
        return "context_not_interruptible"
    return None
