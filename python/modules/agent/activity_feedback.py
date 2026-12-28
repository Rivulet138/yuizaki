from __future__ import annotations

import json
import math
import time
from collections.abc import Mapping
from dataclasses import asdict
from typing import Any

from .activity_frame_models import (
    BEHAVIOR_FEEDBACK_KINDS,
    FEEDBACK_KINDS,
    ProactiveSettings,
    _activity_category,
    _bounded_id,
)


class ActivityFeedbackMixin:
    """Transactional feedback recording and behavioral summary operations."""

    def record_feedback(
        self,
        workspace_id: str,
        *,
        feedback_id: str,
        job_id: str,
        request_id: str,
        source_kind: str,
        kind: str,
        latest_delivered: bool = False,
        now: float | None = None,
    ) -> tuple[bool, str, list[tuple[str, str]]]:
        workspace = _bounded_id(workspace_id, "workspaceId")
        feedback = _bounded_id(feedback_id, "feedbackId")
        if kind not in FEEDBACK_KINDS:
            raise ValueError("unknown feedback kind")
        current = time.time() if now is None else float(now)
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                """SELECT job_id, request_id, kind, source_kind FROM proactive_feedback
                   WHERE workspace_id = ? AND feedback_id = ?""",
                (workspace, feedback),
            ).fetchone()
            if existing is not None:
                same = (
                    existing["job_id"] == job_id
                    and existing["request_id"] == request_id
                    and existing["kind"] == kind
                )
                if not same:
                    raise ValueError("feedbackId is already bound to another feedback record")
                return False, str(existing["source_kind"]), []
            if latest_delivered:
                opportunity = self._latest_delivered_locked(conn, workspace, current)
                if opportunity is None or (
                    opportunity["job_id"], opportunity["request_id"], opportunity["source_kind"]
                ) != (job_id, request_id, source_kind):
                    raise LookupError("delivered proactive opportunity is no longer available")
            else:
                opportunity = conn.execute(
                    """SELECT source_kind FROM proactive_opportunities
                       WHERE workspace_id = ? AND job_id = ? AND request_id = ? AND source_kind = ?""",
                    (workspace, job_id, request_id, source_kind),
                ).fetchone()
            if opportunity is None:
                raise LookupError("proactive opportunity was not found")
            source_kind = str(opportunity["source_kind"])
            conn.execute(
                """INSERT INTO proactive_feedback(
                     workspace_id, feedback_id, job_id, request_id, source_kind, kind, created_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (workspace, feedback, job_id, request_id, source_kind, kind, current),
            )
            cancelled: list[tuple[str, str]] = []
            if kind in {
                "not_useful",
                "too_frequent",
                "wrong_time",
                "ignored",
                "cancelled",
                "snoozed",
            }:
                cursor = conn.execute(
                    """UPDATE proactive_opportunities
                       SET status = 'cancelled', resolved_at = ?
                       WHERE workspace_id = ? AND job_id = ? AND request_id = ?
                         AND source_kind = ? AND status = 'pending'""",
                    (current, workspace, job_id, request_id, source_kind),
                )
                if cursor.rowcount == 1:
                    cancelled = [(job_id, request_id)]
            if kind == "never_source":
                row = conn.execute(
                    "SELECT settings_json, revision FROM proactive_settings WHERE workspace_id = ?",
                    (workspace,),
                ).fetchone()
                settings = self._settings_from_json(row["settings_json"] if row else None)
                disabled = ProactiveSettings(
                    **{**asdict(settings), "completed_turn_followup_enabled": False}
                ).validate()
                revision = int(row["revision"]) if row and "revision" in row else 0
                conn.execute(
                    """INSERT INTO proactive_settings(workspace_id, settings_json, revision, updated_at)
                       VALUES (?, ?, ?, ?)
                       ON CONFLICT(workspace_id) DO UPDATE SET
                         settings_json = excluded.settings_json,
                         revision = proactive_settings.revision + 1,
                         updated_at = excluded.updated_at""",
                    (workspace, json.dumps(asdict(disabled), sort_keys=True), revision + 1, current),
                )
                pending = conn.execute(
                    """SELECT job_id, request_id FROM proactive_opportunities
                       WHERE workspace_id = ? AND source_kind = ? AND status = 'pending'""",
                    (workspace, source_kind),
                ).fetchall()
                cancelled = [(str(row["job_id"]), str(row["request_id"])) for row in pending]
                conn.execute(
                    """UPDATE proactive_opportunities SET status = 'cancelled', resolved_at = ?
                       WHERE workspace_id = ? AND source_kind = ? AND status = 'pending'""",
                    (current, workspace, source_kind),
                )
        return True, source_kind, cancelled

    def list_feedback(
        self,
        workspace_id: str,
        *,
        source_kind: str | None = None,
        limit: int = 100,
        now: float | None = None,
    ) -> list[dict[str, Any]]:
        """Return bounded, replayable feedback records for policy evaluation."""
        workspace = _bounded_id(workspace_id, "workspaceId")
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 500:
            raise ValueError("limit must be an integer between 1 and 500")
        current = time.time() if now is None else float(now)
        if not math.isfinite(current):
            raise ValueError("now must be a finite timestamp")
        query = (
            "SELECT feedback_id, job_id, request_id, source_kind, kind, created_at "
            "FROM proactive_feedback WHERE workspace_id = ?"
        )
        params: list[Any] = [workspace]
        if source_kind is not None:
            query += " AND source_kind = ?"
            params.append(_bounded_id(source_kind, "sourceKind"))
        query += " ORDER BY created_at DESC, feedback_id DESC LIMIT ?"
        params.append(limit)
        with self._lock, self._connect() as conn:
            self._prune_feedback_locked(conn, workspace, current)
            rows = conn.execute(query, params).fetchall()
        return [
            {
                "feedbackId": str(row["feedback_id"]),
                "jobId": str(row["job_id"]),
                "requestId": str(row["request_id"]),
                "sourceKind": str(row["source_kind"]),
                "kind": str(row["kind"]),
                "createdAt": float(row["created_at"]),
            }
            for row in rows
        ]

    def feedback_summary(
        self,
        workspace_id: str,
        *,
        source_kind: str | None = None,
        now: float | None = None,
    ) -> dict[str, Any]:
        """Aggregate behavioral signals without exposing prompt or tool data."""
        evaluation_time = time.time() if now is None else float(now)
        if not math.isfinite(evaluation_time):
            raise ValueError("now must be a finite timestamp")
        records = self.list_feedback(
            workspace_id,
            source_kind=source_kind,
            limit=500,
            now=evaluation_time,
        )
        counts: dict[str, int] = {}
        for record in records:
            kind = str(record["kind"])
            counts[kind] = counts.get(kind, 0) + 1
        behavioral_total = sum(counts.get(kind, 0) for kind in BEHAVIOR_FEEDBACK_KINDS)
        accepted = counts.get("accepted", 0)
        category_scores: dict[str, float] = {}
        workspace = _bounded_id(workspace_id, "workspaceId")
        with self._lock, self._connect() as conn:
            query = """SELECT f.signals_json
                       FROM proactive_feedback AS p
                       JOIN proactive_opportunities AS o
                         ON o.workspace_id = p.workspace_id AND o.job_id = p.job_id
                        AND o.request_id = p.request_id AND o.source_kind = p.source_kind
                       LEFT JOIN activity_frames AS f
                         ON f.workspace_id = o.workspace_id AND f.frame_id = o.frame_id
                       WHERE p.workspace_id = ?"""
            params: list[Any] = [workspace]
            if source_kind is not None:
                query += " AND p.source_kind = ?"
                params.append(_bounded_id(source_kind, "sourceKind"))
            rows = conn.execute(query, params).fetchall()
            categories: set[str] = set()
            for row in rows:
                try:
                    signals = json.loads(row["signals_json"] or "{}")
                except (TypeError, ValueError):
                    signals = {}
                if isinstance(signals, Mapping):
                    categories.add(_activity_category(signals))
            category_scores = {
                category: self._category_preference_locked(
                    conn, workspace, category, now=evaluation_time
                )
                for category in sorted(categories)
            }
        return {
            "schemaVersion": "yuizaki.proactive-feedback-summary.v1",
            "workspaceId": workspace_id,
            "sourceKind": source_kind,
            "counts": counts,
            "total": len(records),
            "behavioralTotal": behavioral_total,
            "acceptanceRate": (accepted / behavioral_total) if behavioral_total else None,
            "categoryPreferenceScores": category_scores,
        }
