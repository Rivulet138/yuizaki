"""SQLite persistence and opportunity lifecycle for activity frames."""

from __future__ import annotations

import json
import math
import sqlite3
import threading
import time
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path
from typing import Any

from .activity_frame_models import (
    _FEEDBACK_SCORE_WEIGHTS,
    BEHAVIOR_FEEDBACK_KINDS,
    FEEDBACK_HALF_LIFE_SECONDS,
    FEEDBACK_KINDS,
    FEEDBACK_LEARNING_WINDOW_SECONDS,
    FEEDBACK_RETENTION_SECONDS,
    SOURCE_KIND,
    ActivityFrame,
    PolicyDecision,
    ProactiveSettings,
    _activity_category,
    _bounded_id,
    _category_budget,
    _context_gate_reason,
    _feedback_gate,
    _in_quiet_hours,
    _local_clock,
    deterministic_frame_id,
)


class ActivityFrameStore:
    """SQLite projection store with tombstones and transactional budgets."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS activity_frames (
                  workspace_id TEXT NOT NULL,
                  frame_id TEXT NOT NULL,
                  session_id TEXT NOT NULL,
                  source_kind TEXT NOT NULL,
                  source_id TEXT NOT NULL,
                  source_event_id TEXT NOT NULL,
                  source_created_at REAL NOT NULL,
                  created_at REAL NOT NULL,
                  expires_at REAL NOT NULL,
                  projection_version TEXT NOT NULL,
                  policy_version TEXT NOT NULL,
                  signals_json TEXT NOT NULL,
                  PRIMARY KEY (workspace_id, frame_id),
                  UNIQUE (workspace_id, source_kind, source_id)
                );
                CREATE TABLE IF NOT EXISTS activity_frame_tombstones (
                  workspace_id TEXT NOT NULL,
                  source_kind TEXT NOT NULL,
                  source_id TEXT NOT NULL,
                  frame_id TEXT NOT NULL,
                  reason TEXT NOT NULL,
                  deleted_at REAL NOT NULL,
                  PRIMARY KEY (workspace_id, source_kind, source_id)
                );
                CREATE TABLE IF NOT EXISTS proactive_settings (
                  workspace_id TEXT PRIMARY KEY,
                  settings_json TEXT NOT NULL,
                  revision INTEGER NOT NULL DEFAULT 1,
                  updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS proactive_opportunities (
                  workspace_id TEXT NOT NULL,
                  job_id TEXT NOT NULL,
                  request_id TEXT NOT NULL,
                  frame_id TEXT NOT NULL,
                  source_kind TEXT NOT NULL,
                  local_date TEXT NOT NULL,
                  status TEXT NOT NULL,
                  created_at REAL NOT NULL,
                  resolved_at REAL,
                  expires_at REAL,
                  PRIMARY KEY (workspace_id, job_id)
                );
                CREATE TABLE IF NOT EXISTS proactive_feedback (
                  workspace_id TEXT NOT NULL,
                  feedback_id TEXT NOT NULL,
                  job_id TEXT NOT NULL,
                  request_id TEXT NOT NULL,
                  source_kind TEXT NOT NULL,
                  kind TEXT NOT NULL,
                  created_at REAL NOT NULL,
                  PRIMARY KEY (workspace_id, feedback_id)
                );
                """
            )
            settings_columns = {
                str(row["name"])
                for row in conn.execute("PRAGMA table_info(proactive_settings)").fetchall()
            }
            if "revision" not in settings_columns:
                conn.execute(
                    "ALTER TABLE proactive_settings ADD COLUMN revision INTEGER NOT NULL DEFAULT 1"
                )
            opportunity_info = conn.execute(
                "PRAGMA table_info(proactive_opportunities)"
            ).fetchall()
            primary_key = [
                str(row["name"])
                for row in sorted(
                    (row for row in opportunity_info if int(row["pk"]) > 0),
                    key=lambda row: int(row["pk"]),
                )
            ]
            if primary_key != ["workspace_id", "job_id"]:
                conn.executescript(
                    """
                    ALTER TABLE proactive_opportunities
                      RENAME TO proactive_opportunities_legacy;
                    CREATE TABLE proactive_opportunities (
                      workspace_id TEXT NOT NULL,
                      job_id TEXT NOT NULL,
                      request_id TEXT NOT NULL,
                      frame_id TEXT NOT NULL,
                      source_kind TEXT NOT NULL,
                      local_date TEXT NOT NULL,
                      status TEXT NOT NULL,
                      created_at REAL NOT NULL,
                      resolved_at REAL,
                      expires_at REAL,
                      PRIMARY KEY (workspace_id, job_id)
                    );
                    INSERT OR IGNORE INTO proactive_opportunities(
                      workspace_id, job_id, request_id, frame_id, source_kind,
                      local_date, status, created_at, resolved_at
                    )
                    SELECT workspace_id, job_id, request_id, frame_id, source_kind,
                           local_date, status, created_at, resolved_at
                    FROM proactive_opportunities_legacy;
                    DROP TABLE proactive_opportunities_legacy;
                    """
                )
                opportunity_info = conn.execute(
                    "PRAGMA table_info(proactive_opportunities)"
                ).fetchall()
            opportunity_columns = {str(row["name"]) for row in opportunity_info}
            if "expires_at" not in opportunity_columns:
                conn.execute("ALTER TABLE proactive_opportunities ADD COLUMN expires_at REAL")
            conn.execute(
                """CREATE INDEX IF NOT EXISTS proactive_opportunity_budget_idx
                   ON proactive_opportunities(workspace_id, local_date, status)"""
            )
            conn.execute(
                """CREATE INDEX IF NOT EXISTS proactive_feedback_retention_idx
                   ON proactive_feedback(workspace_id, created_at)"""
            )

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, timeout=10.0)
        conn.row_factory = sqlite3.Row
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    @staticmethod
    def _settings_from_json(raw: str | None) -> ProactiveSettings:
        data = json.loads(raw) if raw else {}
        return ProactiveSettings(**data).validate()

    @staticmethod
    def _category_usage_locked(
        conn: sqlite3.Connection,
        workspace_id: str,
        local_date: str,
        category: str,
        *,
        exclude_job_id: str | None = None,
    ) -> int:
        rows = conn.execute(
            """SELECT o.job_id, f.signals_json
               FROM proactive_opportunities AS o
               LEFT JOIN activity_frames AS f
                 ON f.workspace_id = o.workspace_id AND f.frame_id = o.frame_id
               WHERE o.workspace_id = ? AND o.local_date = ?
                 AND o.status IN ('pending', 'delivered')""",
            (workspace_id, local_date),
        ).fetchall()
        used = 0
        for row in rows:
            if exclude_job_id is not None and str(row["job_id"]) == exclude_job_id:
                continue
            try:
                signals = json.loads(row["signals_json"] or "{}")
            except (TypeError, ValueError):
                signals = {}
            if isinstance(signals, Mapping) and _activity_category(signals) == category:
                used += 1
        return used

    @staticmethod
    def _category_preference_locked(
        conn: sqlite3.Connection,
        workspace_id: str,
        category: str,
        *,
        now: float,
    ) -> float:
        """Score recent explicit behavior with a bounded exponential decay."""
        rows = conn.execute(
            """SELECT p.kind, p.created_at, f.signals_json
               FROM proactive_feedback AS p
               JOIN proactive_opportunities AS o
                 ON o.workspace_id = p.workspace_id AND o.job_id = p.job_id
                AND o.request_id = p.request_id AND o.source_kind = p.source_kind
               LEFT JOIN activity_frames AS f
                 ON f.workspace_id = o.workspace_id AND f.frame_id = o.frame_id
               WHERE p.workspace_id = ? AND p.created_at >= ?""",
            (workspace_id, now - FEEDBACK_LEARNING_WINDOW_SECONDS),
        ).fetchall()
        score = 0.0
        for row in rows:
            try:
                signals = json.loads(row["signals_json"] or "{}")
            except (TypeError, ValueError):
                signals = {}
            if isinstance(signals, Mapping) and _activity_category(signals) == category:
                age = max(0.0, now - float(row["created_at"]))
                decay = 0.5 ** (age / FEEDBACK_HALF_LIFE_SECONDS)
                score += _FEEDBACK_SCORE_WEIGHTS.get(str(row["kind"]), 0) * decay
        return round(max(-20.0, min(20.0, score)), 2)

    @staticmethod
    def _prune_feedback_locked(
        conn: sqlite3.Connection,
        workspace_id: str,
        current: float,
    ) -> int:
        cursor = conn.execute(
            """DELETE FROM proactive_feedback
               WHERE workspace_id = ? AND created_at < ?""",
            (workspace_id, current - FEEDBACK_RETENTION_SECONDS),
        )
        return int(cursor.rowcount)

    def get_settings(self, workspace_id: str) -> ProactiveSettings:
        workspace = _bounded_id(workspace_id, "workspaceId")
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT settings_json FROM proactive_settings WHERE workspace_id = ?",
                (workspace,),
            ).fetchone()
        return self._settings_from_json(row["settings_json"] if row else None)

    def get_settings_record(self, workspace_id: str) -> tuple[ProactiveSettings, int, float | None]:
        workspace = _bounded_id(workspace_id, "workspaceId")
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT settings_json, revision, updated_at FROM proactive_settings WHERE workspace_id = ?",
                (workspace,),
            ).fetchone()
        if row is None:
            return ProactiveSettings().validate(), 0, None
        return (
            self._settings_from_json(row["settings_json"]),
            int(row["revision"]),
            float(row["updated_at"]),
        )

    def patch_settings(
        self,
        workspace_id: str,
        patch: Mapping[str, Any],
        *,
        expected_revision: int,
        cancelled_pending: list[dict[str, str]] | None = None,
    ) -> tuple[ProactiveSettings, int, float]:
        workspace = _bounded_id(workspace_id, "workspaceId")
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT settings_json, revision FROM proactive_settings WHERE workspace_id = ?",
                (workspace,),
            ).fetchone()
            revision = int(row["revision"]) if row else 0
            if revision != expected_revision:
                raise LookupError(f"settings revision conflict: expected {expected_revision}, current {revision}")
            current = asdict(self._settings_from_json(row["settings_json"] if row else None))
            current.update(dict(patch))
            settings = ProactiveSettings(**current).validate()
            updated_at = time.time()
            next_revision = revision + 1
            conn.execute(
                """INSERT INTO proactive_settings(workspace_id, settings_json, revision, updated_at)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(workspace_id) DO UPDATE SET
                     settings_json = excluded.settings_json,
                     revision = excluded.revision,
                     updated_at = excluded.updated_at""",
                (
                    workspace,
                    json.dumps(asdict(settings), sort_keys=True),
                    next_revision,
                    updated_at,
                ),
            )
            conn.execute(
                """UPDATE activity_frames
                   SET expires_at = source_created_at + ?
                   WHERE workspace_id = ?""",
                (settings.retention_days * 86400, workspace),
            )
            _, minute = _local_clock(updated_at, settings.timezone)
            authority_blocked = (
                not settings.enabled
                or not settings.completed_turn_followup_enabled
                or settings.paused
                or settings.dnd
                or _in_quiet_hours(settings, minute)
            )
            if authority_blocked:
                pending = conn.execute(
                    """SELECT workspace_id, job_id, request_id, source_kind, frame_id
                       FROM proactive_opportunities
                       WHERE workspace_id = ? AND source_kind = ? AND status = 'pending'
                       ORDER BY created_at, job_id""",
                    (workspace, SOURCE_KIND),
                ).fetchall()
                conn.execute(
                    """UPDATE proactive_opportunities
                       SET status = 'cancelled', resolved_at = ?
                       WHERE workspace_id = ? AND source_kind = ? AND status = 'pending'""",
                    (updated_at, workspace, SOURCE_KIND),
                )
                if cancelled_pending is not None:
                    cancelled_pending.extend(self._opportunity_identities(pending))
            pruned = self._prune_expired_locked(conn, workspace, updated_at)
            if cancelled_pending is not None:
                cancelled_pending.extend(pruned)
        return settings, next_revision, updated_at

    def upsert_frame(self, frame: ActivityFrame) -> bool:
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            tombstone = conn.execute(
                """SELECT 1 FROM activity_frame_tombstones
                   WHERE workspace_id = ? AND source_kind = ? AND source_id = ?""",
                (frame.workspace_id, frame.source_kind, frame.source_id),
            ).fetchone()
            if tombstone is not None:
                return False
            conn.execute(
                """INSERT INTO activity_frames(
                     workspace_id, frame_id, session_id, source_kind, source_id,
                     source_event_id, source_created_at, created_at, expires_at,
                     projection_version, policy_version, signals_json
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(workspace_id, source_kind, source_id) DO UPDATE SET
                     frame_id = excluded.frame_id,
                     session_id = excluded.session_id,
                     source_event_id = excluded.source_event_id,
                     source_created_at = excluded.source_created_at,
                     expires_at = excluded.expires_at,
                     projection_version = excluded.projection_version,
                     policy_version = excluded.policy_version,
                     signals_json = excluded.signals_json""",
                (
                    frame.workspace_id,
                    frame.frame_id,
                    frame.session_id,
                    frame.source_kind,
                    frame.source_id,
                    frame.source_event_id,
                    frame.source_created_at,
                    frame.created_at,
                    frame.expires_at,
                    frame.projection_version,
                    frame.policy_version,
                    json.dumps(dict(frame.signals), sort_keys=True),
                ),
            )
        return True

    @staticmethod
    def _row_to_frame(row: sqlite3.Row) -> ActivityFrame:
        return ActivityFrame(
            frame_id=row["frame_id"],
            workspace_id=row["workspace_id"],
            session_id=row["session_id"],
            source_kind=row["source_kind"],
            source_id=row["source_id"],
            source_event_id=row["source_event_id"],
            source_created_at=float(row["source_created_at"]),
            created_at=float(row["created_at"]),
            expires_at=float(row["expires_at"]),
            projection_version=row["projection_version"],
            policy_version=row["policy_version"],
            signals=json.loads(row["signals_json"]),
        )

    def list_frames(self, workspace_id: str, *, limit: int = 50, now: float | None = None) -> list[ActivityFrame]:
        workspace = _bounded_id(workspace_id, "workspaceId")
        current = time.time() if now is None else float(now)
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """SELECT * FROM activity_frames WHERE workspace_id = ? AND expires_at > ?
                   ORDER BY source_created_at DESC, frame_id LIMIT ?""",
                (workspace, current, max(1, min(200, int(limit)))),
            ).fetchall()
        return [self._row_to_frame(row) for row in rows]

    def get_frame(self, workspace_id: str, frame_id: str) -> ActivityFrame | None:
        workspace = _bounded_id(workspace_id, "workspaceId")
        frame = _bounded_id(frame_id, "frameId")
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM activity_frames WHERE workspace_id = ? AND frame_id = ?",
                (workspace, frame),
            ).fetchone()
        return self._row_to_frame(row) if row else None

    def delete_frame(
        self,
        workspace_id: str,
        frame_id: str,
        *,
        reason: str = "user_deleted",
        now: float | None = None,
        cancelled_pending: list[dict[str, str]] | None = None,
    ) -> bool:
        workspace = _bounded_id(workspace_id, "workspaceId")
        frame = _bounded_id(frame_id, "frameId")
        current = time.time() if now is None else float(now)
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                """SELECT source_kind, source_id FROM activity_frames
                   WHERE workspace_id = ? AND frame_id = ?""",
                (workspace, frame),
            ).fetchone()
            if row is None:
                tombstone = conn.execute(
                    """SELECT 1 FROM activity_frame_tombstones
                       WHERE workspace_id = ? AND frame_id = ?""",
                    (workspace, frame),
                ).fetchone()
                return tombstone is not None
            conn.execute(
                """INSERT OR IGNORE INTO activity_frame_tombstones(
                     workspace_id, source_kind, source_id, frame_id, reason, deleted_at
                   ) VALUES (?, ?, ?, ?, ?, ?)""",
                (workspace, row["source_kind"], row["source_id"], frame, reason, current),
            )
            conn.execute(
                "DELETE FROM activity_frames WHERE workspace_id = ? AND frame_id = ?",
                (workspace, frame),
            )
            pending = conn.execute(
                """SELECT workspace_id, job_id, request_id, source_kind, frame_id
                   FROM proactive_opportunities
                   WHERE workspace_id = ? AND frame_id = ? AND status = 'pending'
                   ORDER BY created_at, job_id""",
                (workspace, frame),
            ).fetchall()
            conn.execute(
                """UPDATE proactive_opportunities SET status = 'cancelled', resolved_at = ?
                   WHERE workspace_id = ? AND frame_id = ? AND status = 'pending'""",
                (current, workspace, frame),
            )
            if cancelled_pending is not None:
                cancelled_pending.extend(self._opportunity_identities(pending))
        return True

    def tombstone_source(
        self,
        workspace_id: str,
        source_kind: str,
        source_id: str,
        *,
        reason: str = "source_deleted",
        now: float | None = None,
    ) -> str:
        workspace = _bounded_id(workspace_id, "workspaceId")
        source = _bounded_id(source_id, "sourceId")
        if source_kind != SOURCE_KIND:
            raise ValueError("unknown activity frame source")
        frame_id = deterministic_frame_id(source_kind, source)
        current = time.time() if now is None else float(now)
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute(
                """INSERT OR IGNORE INTO activity_frame_tombstones(
                     workspace_id, source_kind, source_id, frame_id, reason, deleted_at
                   ) VALUES (?, ?, ?, ?, ?, ?)""",
                (workspace, source_kind, source, frame_id, reason, current),
            )
            conn.execute(
                "DELETE FROM activity_frames WHERE workspace_id = ? AND source_kind = ? AND source_id = ?",
                (workspace, source_kind, source),
            )
        return frame_id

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

    def record_feedback(
        self,
        workspace_id: str,
        *,
        feedback_id: str,
        job_id: str,
        request_id: str,
        source_kind: str,
        kind: str,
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
