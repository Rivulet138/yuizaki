"""Application service coordinating activity projections and proactive outcomes."""

from __future__ import annotations

import hashlib
import time
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

from .activity_frame_models import (
    BEHAVIOR_FEEDBACK_KINDS,
    POLICY_VERSION,
    PROJECTION_VERSION,
    SCHEMA_VERSION,
    SOURCE_KIND,
    ActivityFrame,
    PolicyDecision,
    _activity_category,
    _activity_context,
    _bounded_id,
    deterministic_frame_id,
)
from .activity_frame_store import ActivityFrameStore


class ActivityFrameService:
    """Coordinates deterministic projection, policy, and existing heartbeat jobs."""

    def __init__(self, store: ActivityFrameStore, turn_store: Any) -> None:
        self.store = store
        self.turn_store = turn_store
        self._scheduler: Any | None = None

    def bind_scheduler(self, scheduler: Any | None) -> None:
        self._scheduler = scheduler
        if scheduler is not None:
            scheduler.set_proactive_outcome_observer(self.observe_outcome)
            self._restore_pending_opportunities(scheduler)

    def _restore_pending_opportunities(self, scheduler: Any) -> None:
        interruptible = bool(
            not hasattr(scheduler, "proactive_interruptible")
            or scheduler.proactive_interruptible()
        )
        for pending in self.store.list_pending_opportunities():
            workspace_id = str(pending.get("workspace_id") or "")
            frame_id = str(pending.get("frame_id") or "")
            frame = self.store.get_frame(workspace_id, frame_id)
            if frame is None:
                self.store.cancel_pending(
                    workspace_id,
                    str(pending.get("source_kind") or SOURCE_KIND),
                    frame_id=frame_id,
                )
                continue
            decision = self.store.evaluate(
                workspace_id,
                frame,
                interruptible=interruptible,
            )
            if not self._emit_opportunity(frame, decision, pending=pending):
                self.store.cancel_pending(
                    workspace_id,
                    frame.source_kind,
                    frame_id=frame.frame_id,
                )

    @staticmethod
    def project_event(event: Mapping[str, Any], retention_days: int) -> ActivityFrame | None:
        if event.get("event_type") != "turn.committed":
            return None
        payload = event.get("payload")
        if not isinstance(payload, Mapping):
            raise TypeError("activity frame projection requires a turn.committed payload")
        workspace_id = _bounded_id(payload.get("workspace_id") or "default", "workspaceId")
        session_id = _bounded_id(payload.get("session_id"), "sessionId")
        source_id = _bounded_id(event.get("idempotency_key"), "sourceId")
        source_event_id = _bounded_id(str(event.get("event_id")), "sourceEventId")
        authoritative_created_at = payload.get("committed_at") or event.get("created_at")
        if authoritative_created_at is None:
            raise ValueError(
                "turn.committed projection requires an authoritative committed timestamp"
            )
        source_created_at = float(authoritative_created_at)
        messages = payload.get("messages")
        user_message_count = 0
        if isinstance(messages, list):
            user_message_count = min(20, sum(1 for item in messages if isinstance(item, Mapping) and item.get("role") == "user"))
        signals = {
            "kind": SOURCE_KIND,
            "turnCompleted": True,
            "assistantReplyPresent": bool(str(payload.get("reply") or "").strip()),
            "userMessageCount": user_message_count,
            "hadToolCalls": bool(payload.get("tool_calls")),
            "trigger": (
                str(payload.get("trigger"))
                if str(payload.get("trigger") or "") in {"socket", "voice", "schedule", "plugin"}
                else "other"
            ),
        }
        trigger = str(signals["trigger"])
        signals["activityCategory"] = (
            "scheduled"
            if trigger == "schedule"
            else "tool_followup"
            if bool(signals["hadToolCalls"])
            else "conversation"
        )
        signals.update(_activity_context(payload))
        return ActivityFrame(
            frame_id=deterministic_frame_id(SOURCE_KIND, source_id),
            workspace_id=workspace_id,
            session_id=session_id,
            source_kind=SOURCE_KIND,
            source_id=source_id,
            source_event_id=source_event_id,
            source_created_at=source_created_at,
            created_at=source_created_at,
            expires_at=source_created_at + retention_days * 86400,
            projection_version=PROJECTION_VERSION,
            policy_version=POLICY_VERSION,
            signals=signals,
        )

    def project(self, event: Mapping[str, Any], _context: Any | None = None) -> dict[str, Any]:
        payload = event.get("payload")
        workspace_id = str(payload.get("workspace_id") or "default") if isinstance(payload, Mapping) else "default"
        settings = self.store.get_settings(workspace_id)
        frame = self.project_event(event, settings.retention_days)
        if frame is None:
            return {"projected": False, "reason": "unsupported_event"}
        if not self.store.upsert_frame(frame):
            return {"projected": False, "reason": "tombstoned", "frameId": frame.frame_id}
        scheduler = self._scheduler
        interruptible = bool(
            scheduler is None
            or not hasattr(scheduler, "proactive_interruptible")
            or scheduler.proactive_interruptible()
        )
        decision = self.store.evaluate(
            frame.workspace_id,
            frame,
            interruptible=interruptible,
        )
        if decision.allowed:
            self._emit_opportunity(frame, decision)
        elif decision.reason in {"daily_budget", "duplicate"}:
            pending = self.store.pending_for_frame(frame.workspace_id, frame.frame_id)
            if pending is not None:
                self._emit_opportunity(frame, decision, pending=pending)
        return {"projected": True, "frameId": frame.frame_id, "policy": decision.to_api()}

    def _emit_opportunity(
        self,
        frame: ActivityFrame,
        decision: PolicyDecision,
        *,
        pending: Mapping[str, Any] | None = None,
    ) -> bool:
        scheduler = self._scheduler
        if scheduler is None:
            return False
        suffix = hashlib.sha256(
            f"{frame.workspace_id}\0{frame.frame_id}\0{frame.source_kind}".encode()
        ).hexdigest()[:20]
        job_id = str((pending or {}).get("job_id") or f"activityframejob_{suffix}")
        request_id = str((pending or {}).get("request_id") or f"activityframereq_{suffix}")
        local_date = str((pending or {}).get("local_date") or decision.local_date)
        interruptible = bool(
            not hasattr(scheduler, "proactive_interruptible")
            or scheduler.proactive_interruptible()
        )
        pending_expiry = (pending or {}).get("expires_at")
        if pending_expiry is None or pending_expiry == "":
            ttl_seconds = (
                float(scheduler.proactive_opportunity_ttl_seconds())
                if hasattr(scheduler, "proactive_opportunity_ttl_seconds")
                else 120.0
            )
            opportunity_expires_at = time.time() + ttl_seconds
        else:
            opportunity_expires_at = float(str(pending_expiry))
        if not self.store.reserve_opportunity(
            frame.workspace_id,
            job_id=job_id,
            request_id=request_id,
            frame_id=frame.frame_id,
            source_kind=frame.source_kind,
            local_date=local_date,
            interruptible=interruptible,
            expires_at=opportunity_expires_at,
        ):
            return False
        event = {
            "type": "completed_turn_followup",
            "tick": max(0, round(frame.source_created_at * 1000)),
            "at": datetime.fromtimestamp(frame.source_created_at, tz=UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "trigger_reason": "completed_turn_followup",
            "reason_code": "completed_turn_followup",
            "scene_confidence": float(frame.signals.get("scene_confidence", 0.0) or 0.0),
            "user_work_state": str(frame.signals.get("user_work_state") or "unknown"),
            "expected_benefit": str(frame.signals.get("expected_benefit") or "continue_task"),
            "interrupt_cost": str(frame.signals.get("interrupt_cost") or "low"),
            "activity_category": _activity_category(frame.signals),
            "source_kind": frame.source_kind,
            "source_id": frame.source_id,
            "frame_id": frame.frame_id,
            "session_id": frame.session_id,
            "job_id": job_id,
            "request_id": request_id,
            "expires_at": opportunity_expires_at,
            "content_code": SOURCE_KIND,
            "message": "Would you like to continue where we left off?",
        }
        if not scheduler.emit_proactive_opportunity(event, workspace_id=frame.workspace_id):
            self.store.resolve_opportunity(
                workspace_id=frame.workspace_id,
                job_id=job_id,
                request_id=request_id,
                source_kind=frame.source_kind,
                outcome="failed",
            )
            return False
        return True

    def observe_outcome(self, record: Mapping[str, Any], outcome: str) -> bool:
        if str(record.get("source_kind") or "") != SOURCE_KIND:
            return True
        return self.store.resolve_opportunity(
            workspace_id=str(record.get("workspace_id") or ""),
            job_id=str(record.get("job_id") or ""),
            request_id=str(record.get("request_id") or ""),
            source_kind=str(record.get("source_kind") or ""),
            outcome=outcome,
        )

    def get_settings(self, workspace_id: str) -> dict[str, Any]:
        settings, revision, updated_at = self.store.get_settings_record(workspace_id)
        return {
            **settings.to_api(),
            "workspaceId": workspace_id,
            "revision": revision,
            "updatedAt": updated_at,
        }

    def patch_settings(self, workspace_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
        allowed = {
            "expectedRevision",
            "enabled",
            "sourceEnabled",
            "paused",
            "dnd",
            "quietHours",
            "dailyBudget",
            "categoryBudgets",
            "cooldownSeconds",
            "retentionDays",
        }
        unknown = set(payload) - allowed
        if unknown:
            raise ValueError(f"unknown settings fields: {', '.join(sorted(unknown))}")
        expected_revision = payload.get("expectedRevision")
        if isinstance(expected_revision, bool) or not isinstance(expected_revision, int) or expected_revision < 0:
            raise ValueError("expectedRevision must be a non-negative integer")
        patch: dict[str, Any] = {}
        for key in ("enabled", "paused", "dnd"):
            if key in payload:
                if not isinstance(payload[key], bool):
                    raise ValueError(f"{key} must be a boolean")
                patch[key] = payload[key]
        source = payload.get("sourceEnabled")
        if source is not None:
            if not isinstance(source, Mapping) or set(source) != {SOURCE_KIND} or not isinstance(source[SOURCE_KIND], bool):
                raise ValueError(f"sourceEnabled must contain only boolean {SOURCE_KIND}")
            patch["completed_turn_followup_enabled"] = source[SOURCE_KIND]
        quiet = payload.get("quietHours")
        if quiet is not None:
            if not isinstance(quiet, Mapping) or set(quiet) - {"enabled", "start", "end", "timezone"}:
                raise ValueError("quietHours contains unknown fields")
            if "enabled" in quiet and not isinstance(quiet["enabled"], bool):
                raise ValueError("quietHours.enabled must be a boolean")
            mapping = {
                "enabled": "quiet_hours_enabled",
                "start": "quiet_hours_start",
                "end": "quiet_hours_end",
                "timezone": "timezone",
            }
            patch.update({mapping[key]: value for key, value in quiet.items()})
        integer_fields = {
            "dailyBudget": "daily_budget",
            "cooldownSeconds": "cooldown_seconds",
            "retentionDays": "retention_days",
        }
        for external, internal in integer_fields.items():
            if external in payload:
                value = payload[external]
                if isinstance(value, bool) or not isinstance(value, int):
                    raise ValueError(f"{external} must be an integer")
                patch[internal] = value
        if "categoryBudgets" in payload:
            category_budgets = payload["categoryBudgets"]
            if not isinstance(category_budgets, Mapping):
                raise ValueError("categoryBudgets must be an object")
            patch["category_budgets"] = dict(category_budgets)
        cancelled_pending: list[dict[str, str]] = []
        settings, revision, updated_at = self.store.patch_settings(
            workspace_id,
            patch,
            expected_revision=expected_revision,
            cancelled_pending=cancelled_pending,
        )
        self._settle_cancelled_opportunities(
            cancelled_pending,
            reason="proactive_policy_changed",
        )
        return {
            **settings.to_api(),
            "workspaceId": workspace_id,
            "revision": revision,
            "updatedAt": updated_at,
        }

    def list_frames(self, workspace_id: str, limit: int = 50) -> dict[str, Any]:
        self._settle_cancelled_opportunities(
            self.store.prune_expired(workspace_id),
            reason="retention_expired",
        )
        frames = self.store.list_frames(workspace_id, limit=limit)
        return {
            "schemaVersion": SCHEMA_VERSION,
            "workspaceId": workspace_id,
            "frames": [frame.to_api() for frame in frames],
        }

    def delete_frame(self, workspace_id: str, frame_id: str) -> bool:
        cancelled_pending: list[dict[str, str]] = []
        deleted = self.store.delete_frame(
            workspace_id,
            frame_id,
            cancelled_pending=cancelled_pending,
        )
        self._settle_cancelled_opportunities(
            cancelled_pending,
            reason="activity_frame_deleted",
        )
        return deleted

    def rebuild(self, workspace_id: str, limit: int = 1000) -> dict[str, Any]:
        projected = 0
        tombstoned = 0
        for commit in self.turn_store.list_commits(workspace_id, limit=limit):
            frame = self.project_event(commit, self.store.get_settings(workspace_id).retention_days)
            if frame is None:
                continue
            if self.store.upsert_frame(frame):
                projected += 1
            else:
                tombstoned += 1
        return {
            "workspaceId": workspace_id,
            "projected": projected,
            "tombstoned": tombstoned,
            "projectionVersion": PROJECTION_VERSION,
        }

    def feedback(self, workspace_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
        allowed = {"feedbackId", "jobId", "requestId", "sourceKind", "kind"}
        if not allowed <= set(payload) <= allowed | {"latestDelivered"}:
            raise ValueError("feedback requires feedbackId, jobId, requestId, sourceKind, and kind")
        latest_delivered = payload.get("latestDelivered", False)
        if not isinstance(latest_delivered, bool):
            raise ValueError("latestDelivered must be a boolean")  # noqa: TRY004 - preserve existing error contract
        if payload["sourceKind"] != SOURCE_KIND:
            raise ValueError("unknown proactive sourceKind")
        created, source_kind, cancelled = self.store.record_feedback(
            workspace_id,
            feedback_id=str(payload["feedbackId"]),
            job_id=str(payload["jobId"]),
            request_id=str(payload["requestId"]),
            source_kind=str(payload["sourceKind"]),
            kind=str(payload["kind"]),
            latest_delivered=latest_delivered,
        )
        if payload["kind"] == "never_source":
            self._cancel_source_pending(
                workspace_id,
                source_kind,
                "feedback_never_source",
            )
        elif cancelled:
            self._settle_cancelled_opportunities(
                [{"job_id": job_id, "request_id": request_id} for job_id, request_id in cancelled],
                reason=f"feedback_{payload['kind']}",
            )
        recorded_at = time.time()
        return {
            "ok": True,
            "duplicate": not created,
            "feedbackId": payload["feedbackId"],
            "sourceKind": source_kind,
            "feedbackKind": payload["kind"],
            "recordedAt": recorded_at,
            "behavioral": payload["kind"] in BEHAVIOR_FEEDBACK_KINDS,
            "cancelledPending": len(cancelled),
        }

    def feedback_opportunity(self, workspace_id: str) -> dict[str, Any]:
        return {
            "workspaceId": workspace_id,
            "opportunity": self.store.latest_delivered_opportunity(workspace_id),
        }

    def feedback_summary(self, workspace_id: str) -> dict[str, Any]:
        """Return bounded proactive feedback metrics without source content."""
        return self.store.feedback_summary(workspace_id)

    def _cancel_source_pending(
        self,
        workspace_id: str,
        source_kind: str,
        reason: str,
        *,
        frame_id: str | None = None,
    ) -> int:
        self.store.cancel_pending(
            workspace_id,
            source_kind,
            frame_id=frame_id,
        )
        scheduler = self._scheduler
        if scheduler is None:
            return 0
        return int(
            scheduler.cancel_proactive_opportunities(
                workspace_id=workspace_id,
                source_kind=source_kind,
                reason=reason,
                frame_id=frame_id,
            )
        )

    def _settle_cancelled_opportunities(
        self,
        cancelled: list[dict[str, str]],
        *,
        reason: str,
    ) -> int:
        scheduler = self._scheduler
        if scheduler is None:
            return 0
        resolved = 0
        seen: set[tuple[str, str]] = set()
        for identity in cancelled:
            job_id = identity["job_id"]
            request_id = identity["request_id"]
            key = (job_id, request_id)
            if key in seen:
                continue
            seen.add(key)
            if scheduler.resolve_opportunity(
                job_id=job_id,
                request_id=request_id,
                outcome="cancelled",
                reason=reason,
            ):
                resolved += 1
        return resolved
