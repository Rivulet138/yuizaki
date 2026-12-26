"""Connector delivery persistence methods shared by the turn store."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any


class ConnectorDeliveryStoreMixin:
    def connector_delivery(self, delivery_key: str) -> dict[str, Any] | None:
        key = str(delivery_key or "").strip()
        if not key:
            return None
        with self._lock, self._connect() as conn:
            row = conn.execute(
                """SELECT delivery_key, idempotency_key, connector_id, event_id,
                          status, attempt_count, claimed_by, claim_expires_at,
                          last_error, updated_at, delivered_at, message_json, reply_text
                   FROM connector_deliveries WHERE delivery_key = ?""",
                (key,),
            ).fetchone()
        if row is None:
            return None
        return dict(row)

    def record_connector_turn_pending(
        self,
        delivery_key: str,
        idempotency_key: str,
        connector_id: str,
        event_id: str,
        owner_id: str,
        *,
        lease_seconds: float = 30.0,
        message: Mapping[str, Any],
    ) -> bool:
        """Persist enough inbound context to retry a turn before it has a reply."""
        key = str(delivery_key or "").strip()
        if not key:
            raise ValueError("delivery_key is required")
        owner = str(owner_id or "").strip()
        if not owner:
            raise ValueError("owner_id is required")
        now = self._now()
        expires_at = now + max(0.1, float(lease_seconds))
        message_json = json.dumps(dict(message), ensure_ascii=False)
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """INSERT OR IGNORE INTO connector_deliveries
                   (delivery_key, idempotency_key, connector_id, event_id, status,
                    attempt_count, claimed_by, claim_expires_at, last_error, updated_at,
                    delivered_at, message_json, reply_text)
                   VALUES (?, ?, ?, ?, 'processing', 0, ?, ?, NULL, ?, NULL, ?, NULL)""",
                (key, idempotency_key, connector_id, event_id, owner, expires_at, now, message_json),
            )
            return cursor.rowcount == 1

    def mark_connector_turn_failed(self, delivery_key: str, owner_id: str, error: str) -> bool:
        """Make a pre-delivery turn failure visible and manually retryable."""
        now = self._now()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """UPDATE connector_deliveries
                   SET status = 'failed', claimed_by = NULL, claim_expires_at = NULL,
                       last_error = ?, updated_at = ?, delivered_at = NULL
                   WHERE delivery_key = ? AND claimed_by = ? AND status = 'processing'""",
                (str(error)[:2000], now, str(delivery_key), str(owner_id)),
            )
            return cursor.rowcount == 1

    def discard_connector_turn_pending(self, delivery_key: str, owner_id: str) -> bool:
        """Remove an unclaimed turn row when execution is cancelled before delivery."""
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """DELETE FROM connector_deliveries
                   WHERE delivery_key = ? AND status = 'processing'
                     AND claimed_by = ? AND reply_text IS NULL""",
                (str(delivery_key), str(owner_id)),
            )
            return cursor.rowcount == 1

    def recover_stale_connector_turn(self, delivery_key: str) -> bool:
        """Fence and expose a processing row whose owning process lease expired."""
        now = self._now()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """UPDATE connector_deliveries
                   SET status = 'failed', claimed_by = NULL, claim_expires_at = NULL,
                       last_error = 'connector_turn_interrupted', updated_at = ?
                   WHERE delivery_key = ? AND status = 'processing'
                     AND claim_expires_at IS NOT NULL AND claim_expires_at <= ?""",
                (now, str(delivery_key), now),
            )
            return cursor.rowcount == 1

    def claim_connector_delivery(
        self,
        delivery_key: str,
        idempotency_key: str,
        connector_id: str,
        event_id: str,
        owner_id: str,
        *,
        lease_seconds: float = 30.0,
        message: Mapping[str, Any] | None = None,
        reply_text: str | None = None,
    ) -> dict[str, Any]:
        key = str(delivery_key or "").strip()
        owner = str(owner_id or "").strip()
        if not key or not owner:
            raise ValueError("delivery_key and owner_id are required")
        now = self._now()
        expires_at = now + max(0.1, float(lease_seconds))
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                """SELECT status, attempt_count, claimed_by, claim_expires_at,
                          delivered_at FROM connector_deliveries
                   WHERE delivery_key = ?""",
                (key,),
            ).fetchone()
            if row is not None and row["status"] == "delivered":
                return {
                    "status": "delivered",
                    "attempt_count": int(row["attempt_count"] or 0),
                    "delivered_at": row["delivered_at"],
                }
            current_owner = str(row["claimed_by"] or "") if row is not None else ""
            current_expires = float(row["claim_expires_at"] or 0) if row is not None else 0.0
            if current_owner and current_owner != owner and current_expires > now:
                return {
                    "status": "busy",
                    "retry_after": max(0.01, current_expires - now),
                }
            # Expiry releases ownership, not evidence that the provider did
            # not receive a send. Only explicit resolution may unlock it.
            if row is not None and row["status"] == "sending":
                return {"status": "unknown"}
            attempts = int(row["attempt_count"] or 0) + 1 if row is not None else 1
            message_json = json.dumps(dict(message), ensure_ascii=False) if message is not None else None
            conn.execute(
                """INSERT INTO connector_deliveries
                   (delivery_key, idempotency_key, connector_id, event_id, status,
                    attempt_count, claimed_by, claim_expires_at, last_error, updated_at, delivered_at,
                    message_json, reply_text)
                   VALUES (?, ?, ?, ?, 'sending', ?, ?, ?, NULL, ?, NULL, ?, ?)
                   ON CONFLICT(delivery_key) DO UPDATE SET
                     idempotency_key = excluded.idempotency_key,
                     connector_id = excluded.connector_id,
                     event_id = excluded.event_id,
                     status = 'sending',
                     attempt_count = excluded.attempt_count,
                     claimed_by = excluded.claimed_by,
                     claim_expires_at = excluded.claim_expires_at,
                     last_error = NULL,
                     updated_at = excluded.updated_at,
                     delivered_at = NULL,
                     message_json = COALESCE(excluded.message_json, connector_deliveries.message_json),
                     reply_text = COALESCE(excluded.reply_text, connector_deliveries.reply_text)""",
                (key, idempotency_key, connector_id, event_id, attempts, owner, expires_at, now, message_json, reply_text),
            )
        return {"status": "claimed", "attempt_count": attempts, "claim_expires_at": expires_at}

    def claim_connector_turn_retry(
        self,
        delivery_key: str,
        owner_id: str,
        *,
        lease_seconds: float = 15 * 60,
    ) -> dict[str, Any]:
        """Lease a failed pre-delivery turn without presenting it as sending."""
        key = str(delivery_key or "").strip()
        owner = str(owner_id or "").strip()
        if not key or not owner:
            raise ValueError("delivery_key and owner_id are required")
        now = self._now()
        expires_at = now + max(0.1, float(lease_seconds))
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                """SELECT status, attempt_count, claimed_by, claim_expires_at
                   FROM connector_deliveries WHERE delivery_key = ?""",
                (key,),
            ).fetchone()
            if row is None:
                return {"status": "missing"}
            if row["status"] == "delivered":
                return {"status": "delivered", "attempt_count": int(row["attempt_count"] or 0)}
            if row["status"] != "failed":
                return {"status": "not_retryable"}
            current_owner = str(row["claimed_by"] or "")
            current_expires = float(row["claim_expires_at"] or 0)
            if current_owner and current_owner != owner and current_expires > now:
                return {"status": "busy", "retry_after": max(0.01, current_expires - now)}
            attempts = int(row["attempt_count"] or 0) + 1
            cursor = conn.execute(
                """UPDATE connector_deliveries
                   SET status = 'failed', attempt_count = ?, claimed_by = ?,
                       claim_expires_at = ?, updated_at = ?
                   WHERE delivery_key = ? AND status = 'failed' AND reply_text IS NULL""",
                (attempts, owner, expires_at, now, key),
            )
            if cursor.rowcount != 1:
                return {"status": "not_retryable"}
        return {"status": "claimed", "attempt_count": attempts, "claim_expires_at": expires_at}

    def promote_connector_turn_retry(
        self,
        delivery_key: str,
        owner_id: str,
        reply_text: str,
        *,
        send_lease_seconds: float = 60.0,
    ) -> bool:
        """Move a regenerated turn into the external delivery phase."""
        now = self._now()
        expires_at = now + max(0.1, float(send_lease_seconds))
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """UPDATE connector_deliveries
                   SET status = 'sending', reply_text = ?, last_error = NULL,
                       claim_expires_at = ?, updated_at = ?
                   WHERE delivery_key = ? AND claimed_by = ? AND status = 'failed'""",
                (str(reply_text), expires_at, now, str(delivery_key), str(owner_id)),
            )
            return cursor.rowcount == 1

    def release_connector_turn_retry(
        self,
        delivery_key: str,
        owner_id: str,
        error: str,
    ) -> bool:
        """Release a failed turn retry so the user can try again immediately."""
        now = self._now()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """UPDATE connector_deliveries
                   SET status = 'failed', claimed_by = NULL, claim_expires_at = NULL,
                       last_error = ?, updated_at = ?
                   WHERE delivery_key = ? AND claimed_by = ? AND status = 'failed'""",
                (str(error)[:2000], now, str(delivery_key), str(owner_id)),
            )
            return cursor.rowcount == 1

    def mark_connector_delivery_sent(self, delivery_key: str, owner_id: str) -> bool:
        now = self._now()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """UPDATE connector_deliveries
                   SET status = 'delivered', claimed_by = NULL, claim_expires_at = NULL,
                       updated_at = ?, delivered_at = ?
                   WHERE delivery_key = ? AND claimed_by = ? AND status = 'sending'""",
                (now, now, str(delivery_key), str(owner_id)),
            )
            return cursor.rowcount == 1

    def resolve_connector_delivery(self, delivery_key: str, outcome: str) -> bool:
        """Resolve an orphaned send after an operator checked the provider.

        A send is only resolvable after its lease has expired (or was already
        cleared).  This prevents the governance UI from racing an active
        provider call while still giving a crashed process a finite recovery
        path.  The caller must provide an explicit ``delivered`` or ``failed``
        outcome; this method never infers the external effect.
        """
        key = str(delivery_key or "").strip()
        normalized = str(outcome or "").strip().lower()
        if not key or normalized not in {"delivered", "failed"}:
            return False
        now = self._now()
        if normalized == "delivered":
            status = "delivered"
            last_error = None
            delivered_at = now
        else:
            status = "failed"
            last_error = "manual_resolution_failed"
            delivered_at = None
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """UPDATE connector_deliveries
                   SET status = ?, claimed_by = NULL, claim_expires_at = NULL,
                       last_error = ?, updated_at = ?, delivered_at = ?
                   WHERE delivery_key = ? AND status = 'sending'
                     AND (claim_expires_at IS NULL OR claim_expires_at <= ?)""",
                (status, last_error, now, delivered_at, key, now),
            )
            return cursor.rowcount == 1

    def list_connector_deliveries(
        self,
        *,
        connector_id: str | None = None,
        status: str | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """Return recent connector delivery attempts for operational inspection."""
        clauses: list[str] = []
        params: list[Any] = []
        if connector_id:
            clauses.append("connector_id = ?")
            params.append(str(connector_id).strip().lower())
        if status:
            clauses.append("status = ?")
            params.append(str(status).strip().lower())
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(max(1, min(500, int(limit))))
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """SELECT delivery_key, idempotency_key, connector_id, event_id, status,
                          attempt_count, claimed_by, claim_expires_at, last_error,
                          updated_at, delivered_at, message_json, reply_text
                   FROM connector_deliveries""" + where + " ORDER BY updated_at DESC LIMIT ?",
                params,
            ).fetchall()
        return [dict(row) for row in rows]

    def reset_connector_delivery_for_retry(self, delivery_key: str) -> bool:
        """Release a failed delivery; unknown sends need explicit resolution."""
        key = str(delivery_key or "").strip()
        if not key:
            return False
        now = self._now()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """UPDATE connector_deliveries
                   SET claimed_by = NULL, claim_expires_at = NULL, updated_at = ?
                   WHERE delivery_key = ? AND status = 'failed'
                     AND (claimed_by IS NULL OR
                          (typeof(claim_expires_at) IN ('integer', 'real') AND claim_expires_at <= ?))""",
                (now, key, now),
            )
            return cursor.rowcount == 1

    def mark_connector_delivery_failed(
        self,
        delivery_key: str,
        owner_id: str,
        error: str,
    ) -> bool:
        now = self._now()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """UPDATE connector_deliveries
                   SET status = 'failed', claimed_by = NULL, claim_expires_at = NULL,
                       last_error = ?, updated_at = ?, delivered_at = NULL
                   WHERE delivery_key = ? AND claimed_by = ? AND status = 'sending'""",
                (str(error)[:2000], now, str(delivery_key), str(owner_id)),
            )
            return cursor.rowcount == 1
