"""Ordered SQLite outbox operations for turn commit persistence."""
from __future__ import annotations

import json
from typing import Any



class TurnOutboxStoreMixin:
    def pending_outbox(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """SELECT event_id, idempotency_key, event_type, payload_json,
                          available_at, attempt_count, claimed_by,
                          claim_expires_at, last_error, dead_lettered_at
                   FROM turn_outbox
                   WHERE delivered_at IS NULL AND dead_lettered_at IS NULL
                   ORDER BY event_id LIMIT ?""",
                (max(1, int(limit)),),
            ).fetchall()
        return [
            {
                "event_id": row["event_id"],
                "idempotency_key": row["idempotency_key"],
                "event_type": row["event_type"],
                "payload": self._load_persisted_payload(json.loads(row["payload_json"])),
                "available_at": row["available_at"],
                "attempt_count": row["attempt_count"],
                "claimed_by": row["claimed_by"],
                "claim_expires_at": row["claim_expires_at"],
                "last_error": row["last_error"],
                "dead_lettered_at": row["dead_lettered_at"],
            }
            for row in rows
        ]

    def claim_next_outbox(
        self,
        owner_id: str,
        *,
        lease_seconds: float = 30.0,
    ) -> dict[str, Any] | None:
        """Claim the oldest pending event while preserving global ordering."""
        now = self._now()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                """SELECT event_id, idempotency_key, event_type, payload_json,
                          available_at, attempt_count, claimed_by, claim_expires_at
                   FROM turn_outbox
                   WHERE delivered_at IS NULL AND dead_lettered_at IS NULL
                   ORDER BY event_id LIMIT 1"""
            ).fetchone()
            if row is None:
                return None
            available_at = float(row["available_at"] or 0)
            claim_expires_at = float(row["claim_expires_at"] or 0)
            current_owner = str(row["claimed_by"] or "")
            if available_at > now:
                return {"status": "waiting", "retry_after": available_at - now}
            if current_owner and claim_expires_at > now:
                return {"status": "busy", "retry_after": claim_expires_at - now}
            event_id = int(row["event_id"])
            expires_at = now + max(0.1, float(lease_seconds))
            cursor = conn.execute(
                """UPDATE turn_outbox
                   SET claimed_by = ?, claim_expires_at = ?
                   WHERE event_id = ? AND delivered_at IS NULL
                     AND dead_lettered_at IS NULL
                     AND (claimed_by IS NULL OR claim_expires_at <= ?)""",
                (owner_id, expires_at, event_id, now),
            )
            if cursor.rowcount != 1:
                return {"status": "busy", "retry_after": 0.05}
            outcome = {
                "status": "claimed",
                "event_id": event_id,
                "idempotency_key": row["idempotency_key"],
                "event_type": row["event_type"],
                "payload": self._load_persisted_payload(json.loads(row["payload_json"])),
                "attempt_count": int(row["attempt_count"] or 0),
                "claim_expires_at": expires_at,
            }
        self._reach_barrier(
            "outbox_claim.acquired",
            event_id=event_id,
            owner_id=owner_id,
        )
        return outcome

    def fail_outbox(
        self,
        event_id: int,
        owner_id: str,
        error: str,
        *,
        retry_delay: float,
        max_attempts: int,
    ) -> dict[str, Any]:
        now = self._now()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                """SELECT attempt_count FROM turn_outbox
                   WHERE event_id = ? AND claimed_by = ?
                     AND delivered_at IS NULL AND dead_lettered_at IS NULL""",
                (int(event_id), owner_id),
            ).fetchone()
            if row is None:
                return {"updated": False, "dead_lettered": False}
            attempt_count = int(row["attempt_count"] or 0) + 1
            dead_lettered = attempt_count >= max(1, int(max_attempts))
            conn.execute(
                """UPDATE turn_outbox SET attempt_count = ?, last_error = ?,
                          available_at = ?, claimed_by = NULL,
                          claim_expires_at = NULL, dead_lettered_at = ?
                   WHERE event_id = ? AND claimed_by = ?""",
                (
                    attempt_count,
                    str(error)[:2000],
                    now + max(0.0, float(retry_delay)),
                    now if dead_lettered else None,
                    int(event_id),
                    owner_id,
                ),
            )
        return {"updated": True, "dead_lettered": dead_lettered}

    def renew_outbox_claim(
        self,
        event_id: int,
        owner_id: str,
        *,
        lease_seconds: float = 30.0,
    ) -> bool:
        now = self._now()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """UPDATE turn_outbox SET claim_expires_at = ?
                   WHERE event_id = ? AND claimed_by = ?
                     AND claim_expires_at > ? AND delivered_at IS NULL
                     AND dead_lettered_at IS NULL""",
                (
                    now + max(0.1, float(lease_seconds)),
                    int(event_id),
                    owner_id,
                    now,
                ),
            )
            renewed = cursor.rowcount == 1
        if renewed:
            self._reach_barrier(
                "outbox_claim.renewed",
                event_id=int(event_id),
                owner_id=owner_id,
            )
        return renewed

    def acknowledge(self, event_id: int, owner_id: str | None = None) -> bool:
        now = self._now()
        with self._lock, self._connect() as conn:
            if owner_id is None:
                cursor = conn.execute(
                    "UPDATE turn_outbox SET delivered_at = ? WHERE event_id = ?",
                    (now, int(event_id)),
                )
            else:
                cursor = conn.execute(
                    """UPDATE turn_outbox SET delivered_at = ?, claimed_by = NULL,
                              claim_expires_at = NULL
                       WHERE event_id = ? AND claimed_by = ? AND claim_expires_at > ?""",
                    (now, int(event_id), owner_id, now),
                )
            acknowledged = cursor.rowcount == 1
        if acknowledged:
            self._reach_barrier(
                "outbox.acknowledged",
                event_id=int(event_id),
                owner_id=owner_id,
            )
        return acknowledged

    def acknowledged_projections(self, event_id: int) -> set[str]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT projection_name FROM turn_outbox_projection_acks WHERE event_id = ?",
                (int(event_id),),
            ).fetchall()
        return {str(row["projection_name"]) for row in rows}

    def acknowledge_projection(
        self,
        event_id: int,
        projection_name: str,
        owner_id: str | None = None,
    ) -> bool:
        now = self._now()
        with self._lock, self._connect() as conn:
            if owner_id is not None:
                claimed = conn.execute(
                    """SELECT 1 FROM turn_outbox
                       WHERE event_id = ? AND claimed_by = ? AND claim_expires_at > ?
                         AND delivered_at IS NULL AND dead_lettered_at IS NULL""",
                    (int(event_id), owner_id, now),
                ).fetchone()
                if claimed is None:
                    return False
            cursor = conn.execute(
                """INSERT OR IGNORE INTO turn_outbox_projection_acks
                   (event_id, projection_name, delivered_at) VALUES (?, ?, ?)""",
                (int(event_id), str(projection_name), now),
            )
            acknowledged = cursor.rowcount == 1
        if acknowledged:
            self._reach_barrier(
                "outbox_projection.acknowledged",
                event_id=int(event_id),
                projection_name=str(projection_name),
                owner_id=owner_id,
            )
        return acknowledged

    def outbox_diagnostics(self) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                """SELECT
                     SUM(CASE WHEN delivered_at IS NULL AND dead_lettered_at IS NULL THEN 1 ELSE 0 END) AS pending,
                     SUM(CASE WHEN delivered_at IS NOT NULL THEN 1 ELSE 0 END) AS delivered,
                     SUM(CASE WHEN dead_lettered_at IS NOT NULL THEN 1 ELSE 0 END) AS dead_lettered,
                     MAX(attempt_count) AS max_attempts
                   FROM turn_outbox"""
            ).fetchone()
        return {
            "pending": int(row["pending"] or 0),
            "delivered": int(row["delivered"] or 0),
            "dead_lettered": int(row["dead_lettered"] or 0),
            "max_attempts": int(row["max_attempts"] or 0),
        }

