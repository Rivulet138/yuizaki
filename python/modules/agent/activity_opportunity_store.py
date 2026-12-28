"""Opportunity evaluation and lifecycle persistence for activity frames."""

from __future__ import annotations

import json
import sqlite3
import time
from typing import Any

from .activity_frame_models import (
    ActivityFrame,
    PolicyDecision,
    _activity_category,
    _bounded_id,
    _category_budget,
    _context_gate_reason,
    _feedback_gate,
    _in_quiet_hours,
    _local_clock,
)


class ActivityOpportunityStoreMixin:
    @staticmethod
    def _opportunity_identities(rows: Any) -> list[dict[str, str]]:
        return [
            {
                "workspace_id": str(row["workspace_id"]),
                "job_id": str(row["job_id"]),
                "request_id": str(row["request_id"]),
                "source_kind": str(row["source_kind"]),
                "frame_id": str(row["frame_id"]),
            }
            for row in rows
        ]

    @classmethod
    def _prune_expired_locked(
        cls,
        conn: sqlite3.Connection,
        workspace: str,
        current: float,
    ) -> list[dict[str, str]]:
        pending = conn.execute(
            """SELECT o.workspace_id, o.job_id, o.request_id, o.source_kind, o.frame_id
               FROM proactive_opportunities AS o
               JOIN activity_frames AS f
                 ON f.workspace_id = o.workspace_id AND f.frame_id = o.frame_id
               WHERE f.workspace_id = ? AND f.expires_at <= ? AND o.status = 'pending'
               ORDER BY o.created_at, o.job_id""",
            (workspace, current),
        ).fetchall()
        rows = conn.execute(
            """SELECT frame_id, source_kind, source_id FROM activity_frames
               WHERE workspace_id = ? AND expires_at <= ?""",
            (workspace, current),
        ).fetchall()
        for row in rows:
            conn.execute(
                """INSERT OR IGNORE INTO activity_frame_tombstones(
                     workspace_id, source_kind, source_id, frame_id, reason, deleted_at
                   ) VALUES (?, ?, ?, ?, 'retention_expired', ?)""",
                (workspace, row["source_kind"], row["source_id"], row["frame_id"], current),
            )
            conn.execute(
                """UPDATE proactive_opportunities
                   SET status = 'cancelled', resolved_at = ?
                   WHERE workspace_id = ? AND frame_id = ? AND status = 'pending'""",
                (current, workspace, row["frame_id"]),
            )
        conn.execute(
            "DELETE FROM activity_frames WHERE workspace_id = ? AND expires_at <= ?",
            (workspace, current),
        )
        cls._prune_feedback_locked(conn, workspace, current)
        return cls._opportunity_identities(pending)

    def prune_expired(
        self,
        workspace_id: str,
        *,
        now: float | None = None,
    ) -> list[dict[str, str]]:
        workspace = _bounded_id(workspace_id, "workspaceId")
        current = time.time() if now is None else float(now)
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            return self._prune_expired_locked(conn, workspace, current)

    def evaluate(
        self,
        workspace_id: str,
        frame: ActivityFrame,
        *,
        now: float | None = None,
        interruptible: bool = True,
    ) -> PolicyDecision:
        workspace = _bounded_id(workspace_id, "workspaceId")
        current = time.time() if now is None else float(now)
        settings = self.get_settings(workspace)
        local_date, minute = _local_clock(current, settings.timezone)
        category = _activity_category(frame.signals)
        category_limit = _category_budget(settings, category)
        with self._lock, self._connect() as conn:
            delivered = int(
                conn.execute(
                    """SELECT COUNT(*) AS count FROM proactive_opportunities
                       WHERE workspace_id = ? AND local_date = ? AND status = 'delivered'""",
                    (workspace, local_date),
                ).fetchone()["count"]
            )
            pending = int(
                conn.execute(
                    """SELECT COUNT(*) AS count FROM proactive_opportunities
                       WHERE workspace_id = ? AND local_date = ? AND status = 'pending'""",
                    (workspace, local_date),
                ).fetchone()["count"]
            )
            last_delivered = conn.execute(
                """SELECT MAX(resolved_at) AS at FROM proactive_opportunities
                   WHERE workspace_id = ? AND source_kind = ? AND status = 'delivered'""",
                (workspace, frame.source_kind),
            ).fetchone()["at"]
            latest_feedback = conn.execute(
                """SELECT kind, created_at FROM proactive_feedback
                   WHERE workspace_id = ? AND source_kind = ?
                   ORDER BY created_at DESC LIMIT 1""",
                (workspace, frame.source_kind),
            ).fetchone()
            duplicate = conn.execute(
                """SELECT 1 FROM proactive_opportunities
                   WHERE workspace_id = ? AND frame_id = ? LIMIT 1""",
                (workspace, frame.frame_id),
            ).fetchone() is not None
            category_used = self._category_usage_locked(
                conn, workspace, local_date, category
            )
            preference_score = self._category_preference_locked(
                conn, workspace, category, now=current
            )
        remaining = max(0, settings.daily_budget - delivered)
        remaining_category = max(0, category_limit - category_used)
        reason = "allowed"
        if not settings.enabled:
            reason = "global_disabled"
        elif not settings.completed_turn_followup_enabled:
            reason = "source_disabled"
        elif settings.paused:
            reason = "user_paused"
        elif frame.expires_at <= current or self.get_frame(workspace, frame.frame_id) is None:
            reason = "frame_inactive"
        elif settings.dnd:
            reason = "dnd"
        elif _in_quiet_hours(settings, minute):
            reason = "quiet_hours"
        elif not interruptible:
            reason = "not_interruptible"
        elif (context_reason := _context_gate_reason(frame.signals)) is not None:
            reason = context_reason
        elif latest_feedback is not None and (
            feedback_reason := _feedback_gate(
                str(latest_feedback["kind"]),
                float(latest_feedback["created_at"]),
                now=current,
                settings=settings,
            )
        ) is not None:
            reason = feedback_reason
        elif last_delivered is not None and current - float(last_delivered) < settings.cooldown_seconds:
            reason = "cooldown"
        elif delivered + pending >= settings.daily_budget:
            reason = "daily_budget"
        elif category_used >= category_limit:
            reason = "category_budget"
        elif preference_score <= -2:
            reason = "feedback_category_disfavored"
        elif duplicate:
            reason = "duplicate"
        return PolicyDecision(
            reason == "allowed",
            reason,
            current,
            local_date,
            remaining,
            category,
            remaining_category,
            preference_score,
        )

    def reserve_opportunity(
        self,
        workspace_id: str,
        *,
        job_id: str,
        request_id: str,
        frame_id: str,
        source_kind: str,
        local_date: str,
        interruptible: bool = True,
        expires_at: float | None = None,
        now: float | None = None,
    ) -> bool:
        workspace = _bounded_id(workspace_id, "workspaceId")
        current = time.time() if now is None else float(now)
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                """SELECT workspace_id, request_id, frame_id, source_kind,
                          local_date, status, expires_at
                   FROM proactive_opportunities
                   WHERE workspace_id = ? AND job_id = ?""",
                (workspace, job_id),
            ).fetchone()
            settings_row = conn.execute(
                "SELECT settings_json FROM proactive_settings WHERE workspace_id = ?",
                (workspace,),
            ).fetchone()
            settings = self._settings_from_json(
                settings_row["settings_json"] if settings_row else None
            )
            if (
                not settings.enabled
                or not settings.completed_turn_followup_enabled
                or settings.paused
                or settings.dnd
            ):
                return False
            computed_local_date, minute = _local_clock(current, settings.timezone)
            if _in_quiet_hours(settings, minute) or not interruptible:
                return False
            frame = conn.execute(
                """SELECT source_kind, source_id, session_id, source_created_at, expires_at,
                          signals_json
                   FROM activity_frames
                   WHERE workspace_id = ? AND frame_id = ? AND source_kind = ?
                     AND expires_at > ?""",
                (workspace, frame_id, source_kind, current),
            ).fetchone()
            if frame is None:
                return False
            try:
                frame_signals = json.loads(frame["signals_json"] or "{}")
            except (TypeError, ValueError):
                frame_signals = {}
            category = _activity_category(frame_signals)
            category_limit = _category_budget(settings, category)
            if _context_gate_reason(frame_signals) is not None:
                return False
            tombstoned = conn.execute(
                """SELECT 1 FROM activity_frame_tombstones
                   WHERE workspace_id = ? AND source_kind = ? AND source_id = ?""",
                (workspace, source_kind, frame["source_id"]),
            ).fetchone()
            if tombstoned is not None:
                return False
            effective_frame_expiry = min(
                float(frame["expires_at"]),
                float(frame["source_created_at"]) + settings.retention_days * 86400,
            )
            if effective_frame_expiry <= current:
                return False
            last_delivered = conn.execute(
                """SELECT MAX(resolved_at) AS at FROM proactive_opportunities
                   WHERE workspace_id = ? AND source_kind = ? AND status = 'delivered'""",
                (workspace, source_kind),
            ).fetchone()["at"]
            latest_feedback = conn.execute(
                """SELECT kind, created_at FROM proactive_feedback
                   WHERE workspace_id = ? AND source_kind = ?
                   ORDER BY created_at DESC LIMIT 1""",
                (workspace, source_kind),
            ).fetchone()
            if latest_feedback is not None and _feedback_gate(
                str(latest_feedback["kind"]),
                float(latest_feedback["created_at"]),
                now=current,
                settings=settings,
            ) is not None:
                return False
            if (
                last_delivered is not None
                and current - float(last_delivered) < settings.cooldown_seconds
            ):
                return False
            exact_existing = bool(
                existing is not None
                and existing["request_id"] == request_id
                and existing["frame_id"] == frame_id
                and existing["source_kind"] == source_kind
                and existing["status"] == "pending"
                and (
                    existing["expires_at"] is None
                    or float(existing["expires_at"]) > current
                )
            )
            if existing is not None and not exact_existing:
                return False
            duplicate = conn.execute(
                """SELECT 1 FROM proactive_opportunities
                   WHERE workspace_id = ? AND frame_id = ?
                     AND NOT (workspace_id = ? AND job_id = ?)
                   LIMIT 1""",
                (workspace, frame_id, workspace, job_id),
            ).fetchone()
            if duplicate is not None:
                return False
            used = int(
                conn.execute(
                    """SELECT COUNT(*) AS count FROM proactive_opportunities
                       WHERE workspace_id = ? AND local_date = ?
                         AND status IN ('pending', 'delivered')
                         AND NOT (workspace_id = ? AND job_id = ?)""",
                    (workspace, computed_local_date, workspace, job_id),
                ).fetchone()["count"]
            )
            if used >= settings.daily_budget:
                return False
            category_used = self._category_usage_locked(
                conn,
                workspace,
                computed_local_date,
                category,
                exclude_job_id=job_id,
            )
            if category_used >= category_limit:
                return False
            if self._category_preference_locked(
                conn, workspace, category, now=current
            ) <= -2:
                return False
            opportunity_expires_at = (
                min(float(expires_at), effective_frame_expiry)
                if expires_at is not None
                else effective_frame_expiry
            )
            if opportunity_expires_at <= current:
                return False
            if exact_existing:
                conn.execute(
                    """UPDATE proactive_opportunities
                       SET local_date = ?, expires_at = ?
                       WHERE workspace_id = ? AND job_id = ? AND status = 'pending'""",
                    (computed_local_date, opportunity_expires_at, workspace, job_id),
                )
                return True
            conn.execute(
                """INSERT OR IGNORE INTO proactive_opportunities(
                     workspace_id, job_id, request_id, frame_id, source_kind,
                     local_date, status, created_at, expires_at
                   ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)""",
                (
                    workspace,
                    job_id,
                    request_id,
                    frame_id,
                    source_kind,
                    computed_local_date,
                    current,
                    opportunity_expires_at,
                ),
            )
            return conn.execute("SELECT changes() AS count").fetchone()["count"] == 1

    def pending_for_frame(self, workspace_id: str, frame_id: str) -> dict[str, str] | None:
        workspace = _bounded_id(workspace_id, "workspaceId")
        with self._lock, self._connect() as conn:
            row = conn.execute(
                """SELECT job_id, request_id, local_date, expires_at
                   FROM proactive_opportunities
                   WHERE workspace_id = ? AND frame_id = ? AND status = 'pending'""",
                (workspace, frame_id),
            ).fetchone()
        if row is None:
            return None
        return {
            "job_id": str(row["job_id"]),
            "request_id": str(row["request_id"]),
            "local_date": str(row["local_date"]),
            "expires_at": str(row["expires_at"] or ""),
        }

    @staticmethod
    def _latest_delivered_locked(
        conn: sqlite3.Connection, workspace: str, now: float,
    ) -> sqlite3.Row | None:
        # Once superseded, an older delivery stays unavailable when the latest expires.
        row = conn.execute(
            """SELECT o.job_id, o.request_id, o.frame_id, o.source_kind, f.source_id,
                      MIN(COALESCE(o.expires_at, f.expires_at), f.expires_at) AS expires_at
               FROM proactive_opportunities AS o
               LEFT JOIN activity_frames AS f
                 ON f.workspace_id = o.workspace_id AND f.frame_id = o.frame_id
                AND f.source_kind = o.source_kind
               WHERE o.workspace_id = ? AND o.status = 'delivered'
               ORDER BY o.resolved_at DESC, o.job_id DESC LIMIT 1""",
            (workspace,),
        ).fetchone()
        if row is None or row["expires_at"] is None or row["expires_at"] <= now:
            return None
        return row

    def latest_delivered_opportunity(self, workspace_id: str) -> dict[str, Any] | None:
        workspace = _bounded_id(workspace_id, "workspaceId")
        with self._lock, self._connect() as conn:
            row = self._latest_delivered_locked(conn, workspace, time.time())
        if row is None:
            return None
        return {
            "jobId": row["job_id"],
            "requestId": row["request_id"],
            "frameId": row["frame_id"],
            "sourceKind": row["source_kind"],
            "sourceId": row["source_id"],
            "triggerReason": row["source_kind"],
            "expiresAt": row["expires_at"],
        }

    def list_pending_opportunities(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """SELECT o.workspace_id, o.job_id, o.request_id, o.frame_id,
                          o.source_kind, o.local_date, o.expires_at,
                          f.source_id, f.session_id
                   FROM proactive_opportunities AS o
                   LEFT JOIN activity_frames AS f
                     ON f.workspace_id = o.workspace_id AND f.frame_id = o.frame_id
                   WHERE o.status = 'pending'
                   ORDER BY o.created_at, o.workspace_id, o.job_id"""
            ).fetchall()
        return [dict(row) for row in rows]

    def resolve_opportunity(
        self,
        *,
        workspace_id: str,
        job_id: str,
        request_id: str,
        source_kind: str,
        outcome: str,
        now: float | None = None,
    ) -> bool:
        current = time.time() if now is None else float(now)
        if outcome not in {"delivered", "suppressed", "expired", "cancelled", "failed"}:
            raise ValueError("unknown proactive opportunity outcome")
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                """SELECT workspace_id, request_id, frame_id, source_kind,
                          status, expires_at
                   FROM proactive_opportunities
                   WHERE workspace_id = ? AND job_id = ?""",
                (workspace_id, job_id),
            ).fetchone()
            if row is None or any(
                (
                    row["workspace_id"] != workspace_id,
                    row["request_id"] != request_id,
                    row["source_kind"] != source_kind,
                )
            ):
                return False
            if row["status"] == outcome:
                return True
            if row["status"] != "pending":
                return False
            local_date: str | None = None
            if outcome == "delivered":
                settings_row = conn.execute(
                    "SELECT settings_json FROM proactive_settings WHERE workspace_id = ?",
                    (workspace_id,),
                ).fetchone()
                settings = self._settings_from_json(
                    settings_row["settings_json"] if settings_row else None
                )
                local_date, minute = _local_clock(current, settings.timezone)
                if (
                    not settings.enabled
                    or not settings.completed_turn_followup_enabled
                    or settings.paused
                    or settings.dnd
                    or _in_quiet_hours(settings, minute)
                    or (row["expires_at"] is not None and float(row["expires_at"]) <= current)
                ):
                    return False
                frame = conn.execute(
                    """SELECT source_created_at, expires_at FROM activity_frames
                       WHERE workspace_id = ? AND frame_id = ? AND source_kind = ?""",
                    (workspace_id, row["frame_id"], source_kind),
                ).fetchone()
                if frame is None or min(
                    float(frame["expires_at"]),
                    float(frame["source_created_at"]) + settings.retention_days * 86400,
                ) <= current:
                    return False
                delivered = int(
                    conn.execute(
                        """SELECT COUNT(*) AS count FROM proactive_opportunities
                           WHERE workspace_id = ? AND local_date = ? AND status = 'delivered'""",
                        (workspace_id, local_date),
                    ).fetchone()["count"]
                )
                if delivered >= settings.daily_budget:
                    return False
                last_delivered = conn.execute(
                    """SELECT MAX(resolved_at) AS at FROM proactive_opportunities
                       WHERE workspace_id = ? AND source_kind = ? AND status = 'delivered'""",
                    (workspace_id, source_kind),
                ).fetchone()["at"]
                if (
                    last_delivered is not None
                    and current - float(last_delivered) < settings.cooldown_seconds
                ):
                    return False
            cursor = conn.execute(
                """UPDATE proactive_opportunities
                   SET status = ?, resolved_at = ?, local_date = COALESCE(?, local_date)
                   WHERE workspace_id = ? AND job_id = ? AND request_id = ?
                     AND source_kind = ? AND status = 'pending'""",
                (
                    outcome,
                    current,
                    local_date,
                    workspace_id,
                    job_id,
                    request_id,
                    source_kind,
                ),
            )
            return cursor.rowcount == 1

    def cancel_pending(
        self,
        workspace_id: str,
        source_kind: str,
        *,
        frame_id: str | None = None,
        now: float | None = None,
    ) -> int:
        workspace = _bounded_id(workspace_id, "workspaceId")
        current = time.time() if now is None else float(now)
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if frame_id is None:
                cursor = conn.execute(
                    """UPDATE proactive_opportunities SET status = 'cancelled', resolved_at = ?
                       WHERE workspace_id = ? AND source_kind = ? AND status = 'pending'""",
                    (current, workspace, source_kind),
                )
            else:
                cursor = conn.execute(
                    """UPDATE proactive_opportunities SET status = 'cancelled', resolved_at = ?
                       WHERE workspace_id = ? AND source_kind = ? AND frame_id = ?
                         AND status = 'pending'""",
                    (current, workspace, source_kind, frame_id),
                )
            return cursor.rowcount
