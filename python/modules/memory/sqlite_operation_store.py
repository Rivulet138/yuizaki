"""SQLite-backed memory operation and index rebuild persistence."""

from __future__ import annotations

import json
import sqlite3
from dataclasses import replace
from typing import Any

from .operations import MemoryOperation
from .vector_store import Document

_APPEND_ONLY_HISTORY_LIMITS = {
    "audit": 100,
    "confidence_history": 50,
    "correction_history": 25,
}


class AuthorityRevisionMismatchError(RuntimeError):
    """Raised when a rebuild checkpoint no longer matches SQLite authority."""

    def __init__(self, expected: int, actual: int):
        super().__init__(f"memory authority revision changed: expected {expected}, found {actual}")
        self.expected = expected
        self.actual = actual


def _merge_append_only_metadata(
    current: dict[str, Any],
    incoming: dict[str, Any],
) -> dict[str, Any]:
    merged = dict(incoming)
    for key, limit in _APPEND_ONLY_HISTORY_LIMITS.items():
        raw_current_items = current.get(key)
        raw_incoming_items = incoming.get(key)
        current_items = raw_current_items if isinstance(raw_current_items, list) else []
        incoming_items = raw_incoming_items if isinstance(raw_incoming_items, list) else []
        items = list(current_items)
        for item in incoming_items:
            if item not in items:
                items.append(item)
        overflow = max(0, len(items) - limit)
        merged[key] = items[-limit:]
        if key == "audit":
            truncated = max(
                int(current.get("audit_truncated", 0) or 0),
                int(incoming.get("audit_truncated", 0) or 0),
            ) + overflow
            if truncated:
                merged["audit_truncated"] = truncated
            else:
                merged.pop("audit_truncated", None)
    return merged


class SQLiteMemoryOperationMixin:
    @staticmethod
    def _authority_revision(connection: sqlite3.Connection) -> int:
        row = connection.execute(
            "SELECT authority_revision FROM memory_authority_state WHERE singleton = 1"
        ).fetchone()
        if row is None:
            raise RuntimeError("memory authority state is missing")
        return int(row[0])

    @staticmethod
    def _increment_authority_revision(connection: sqlite3.Connection) -> None:
        connection.execute(
            """
            UPDATE memory_authority_state
            SET authority_revision = authority_revision + 1
            WHERE singleton = 1
            """
        )

    def get_authority_revision(self) -> int:
        with self._db_lock, self._connection() as connection:
            return self._authority_revision(connection)

    def record_operation(self, operation: MemoryOperation) -> None:
        """Persist an operation without changing the document authority revision."""
        with self._db_lock, self._connection() as connection:
            row = connection.execute(
                "SELECT metadata_json FROM memory_documents WHERE id = ?", (operation.document_id,)
            ).fetchone()
            if row is not None and json.loads(row[0]).get("candidate_deleted"):
                # A delayed writer must not refill the ledger after a purge.
                operation = replace(operation, reason=None, evidence=None, details={})
            connection.execute(
                """
                INSERT OR IGNORE INTO memory_operations (
                    operation_id, operation, document_id, at, actor, scope,
                    workspace_id, session_id, reason, evidence_json,
                    before_revision, after_revision, details_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    operation.operation_id,
                    operation.operation,
                    operation.document_id,
                    operation.at,
                    operation.actor,
                    operation.scope,
                    operation.workspace_id,
                    operation.session_id,
                    operation.reason,
                    json.dumps(operation.evidence, ensure_ascii=False, sort_keys=True, default=str)
                    if operation.evidence is not None else None,
                    operation.before_revision,
                    operation.after_revision,
                    json.dumps(operation.details, ensure_ascii=False, sort_keys=True, default=str),
                ),
            )

    def clear_document_payloads(self, document_id: str) -> None:
        with self._db_lock, self._connection() as connection:
            connection.execute(
                "UPDATE memory_operations SET reason = NULL, evidence_json = NULL, details_json = '{}' WHERE document_id = ?",
                (document_id,),
            )

    def list_operations(
        self,
        *,
        document_id: str | None = None,
        scope: str | None = None,
        workspace_id: str | None = None,
        session_id: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        bounded_limit = max(1, min(500, int(limit)))
        workspace_id = str(workspace_id or "").strip() or None
        session_id = str(session_id or "").strip() or None
        clauses: list[str] = []
        params: list[Any] = []
        if document_id:
            clauses.append("document_id = ?")
            params.append(document_id)
        if scope:
            clauses.append("scope = ?")
            params.append(scope)
        if workspace_id:
            clauses.append("workspace_id = ?")
            params.append(workspace_id)
        if scope == "session" and workspace_id is None:
            clauses.append("(workspace_id IS NULL OR workspace_id = '')")
        if session_id:
            clauses.append("session_id = ?")
            params.append(session_id)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(bounded_limit)
        with self._db_lock, self._connection() as connection:
            rows = connection.execute(
                f"""
                SELECT operation_id, operation, document_id, at, actor, scope,
                       workspace_id, session_id, reason, evidence_json,
                       before_revision, after_revision, details_json
                FROM memory_operations
                {where}
                ORDER BY at DESC, operation_id DESC
                LIMIT ?
                """,
                params,
            ).fetchall()
        result: list[dict[str, Any]] = []
        for row in rows:
            evidence = None
            details: dict[str, Any] = {}
            try:
                evidence = json.loads(row[9]) if row[9] else None
            except (TypeError, json.JSONDecodeError):
                evidence = None
            try:
                decoded_details = json.loads(row[12]) if row[12] else {}
                details = decoded_details if isinstance(decoded_details, dict) else {}
            except (TypeError, json.JSONDecodeError):
                details = {}
            result.append({
                "operation_id": str(row[0]),
                "operation": str(row[1]),
                "document_id": str(row[2]),
                "at": str(row[3]),
                "actor": str(row[4]),
                "scope": row[5],
                "workspace_id": row[6],
                "session_id": row[7],
                "reason": row[8],
                "evidence": evidence,
                "before_revision": row[10],
                "after_revision": row[11],
                "details": details,
            })
        return result

    def list_documents_page(
        self,
        snapshot_revision: int,
        cursor_key: str | None,
        limit: int,
    ) -> list[Document]:
        if limit <= 0:
            raise ValueError("limit must be greater than zero")
        with self._db_lock, self._connection() as connection:
            connection.execute("BEGIN")
            actual_revision = self._authority_revision(connection)
            if actual_revision != snapshot_revision:
                raise AuthorityRevisionMismatchError(snapshot_revision, actual_revision)
            if cursor_key is None:
                rows = connection.execute(
                    """
                    SELECT id, text, metadata_json
                    FROM memory_documents
                    ORDER BY id
                    LIMIT ?
                    """,
                    (limit,),
                ).fetchall()
            else:
                rows = connection.execute(
                    """
                    SELECT id, text, metadata_json
                    FROM memory_documents
                    WHERE id > ?
                    ORDER BY id
                    LIMIT ?
                    """,
                    (cursor_key, limit),
                ).fetchall()
        documents: list[Document] = []
        for doc_id, text, metadata_json in rows:
            try:
                metadata = json.loads(metadata_json)
            except (TypeError, json.JSONDecodeError):
                metadata = {}
            documents.append(Document(id=str(doc_id), text=str(text), metadata=metadata))
        return documents

    def list_document_ids(self, snapshot_revision: int) -> list[str]:
        with self._db_lock, self._connection() as connection:
            connection.execute("BEGIN")
            actual_revision = self._authority_revision(connection)
            if actual_revision != snapshot_revision:
                raise AuthorityRevisionMismatchError(snapshot_revision, actual_revision)
            rows = connection.execute(
                "SELECT id FROM memory_documents ORDER BY id"
            ).fetchall()
        return [str(row[0]) for row in rows]

    def activate_index_generation(
        self,
        generation: str,
        snapshot_revision: int,
        embedding_config_revision: str,
    ) -> None:
        if not generation:
            raise ValueError("generation must not be empty")
        with self._db_lock, self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            actual_revision = self._authority_revision(connection)
            if actual_revision != snapshot_revision:
                raise AuthorityRevisionMismatchError(snapshot_revision, actual_revision)
            connection.execute(
                """
                UPDATE memory_authority_state
                SET active_index_generation = ?,
                    active_snapshot_revision = ?,
                    active_embedding_config_revision = ?
                WHERE singleton = 1
                """,
                (generation, snapshot_revision, embedding_config_revision),
            )

    def get_active_index_generation(self) -> dict[str, Any] | None:
        with self._db_lock, self._connection() as connection:
            row = connection.execute(
                """
                SELECT active_index_generation, active_snapshot_revision,
                       active_embedding_config_revision
                FROM memory_authority_state
                WHERE singleton = 1
                """
            ).fetchone()
        if row is None or row[0] is None:
            return None
        return {
            "generation": str(row[0]),
            "snapshot_revision": int(row[1]),
            "embedding_config_revision": str(row[2]),
        }

    def persist_rebuild_job(self, snapshot: dict[str, Any]) -> None:
        """Persist local index-maintenance state for restart recovery."""
        result = snapshot.get("result")
        with self._db_lock, self._connection() as connection:
            connection.execute(
                """
                INSERT INTO memory_index_rebuild_jobs (
                    job_id, state, phase, total_count, processed_count,
                    started_at, updated_at, finished_at, last_error,
                    recoverable, retry_of, result_json, index_generation,
                    snapshot_revision, cursor_key, embedding_config_revision
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(job_id) DO UPDATE SET
                    state = excluded.state,
                    phase = excluded.phase,
                    total_count = excluded.total_count,
                    processed_count = excluded.processed_count,
                    started_at = excluded.started_at,
                    updated_at = excluded.updated_at,
                    finished_at = excluded.finished_at,
                    last_error = excluded.last_error,
                    recoverable = excluded.recoverable,
                    retry_of = excluded.retry_of,
                    result_json = excluded.result_json,
                    index_generation = excluded.index_generation,
                    snapshot_revision = excluded.snapshot_revision,
                    cursor_key = excluded.cursor_key,
                    embedding_config_revision = excluded.embedding_config_revision
                """,
                (
                    str(snapshot.get("job_id") or ""),
                    str(snapshot.get("state") or "unknown"),
                    str(snapshot.get("phase") or "unknown"),
                    int(snapshot.get("total_count") or 0),
                    int(snapshot.get("processed_count") or 0),
                    str(snapshot.get("started_at") or ""),
                    str(snapshot.get("updated_at") or ""),
                    snapshot.get("finished_at"),
                    snapshot.get("last_error"),
                    1 if bool(snapshot.get("recoverable")) else 0,
                    snapshot.get("retry_of"),
                    json.dumps(result, ensure_ascii=False, sort_keys=True, default=str) if result is not None else None,
                    snapshot.get("index_generation"),
                    snapshot.get("snapshot_revision"),
                    snapshot.get("cursor_key"),
                    snapshot.get("embedding_config_revision"),
                ),
            )

    def load_latest_rebuild_job(self) -> dict[str, Any] | None:
        with self._db_lock, self._connection() as connection:
            row = connection.execute(
                """
                SELECT job_id, state, phase, total_count, processed_count,
                       started_at, updated_at, finished_at, last_error,
                       recoverable, retry_of, result_json, index_generation,
                       snapshot_revision, cursor_key, embedding_config_revision
                FROM memory_index_rebuild_jobs
                ORDER BY updated_at DESC, job_id DESC
                LIMIT 1
                """
            ).fetchone()
        if row is None:
            return None
        result: Any = None
        if row[11]:
            try:
                result = json.loads(row[11])
            except (TypeError, json.JSONDecodeError):
                result = None
        return {
            "job_id": str(row[0]),
            "state": str(row[1]),
            "phase": str(row[2]),
            "total_count": int(row[3]),
            "processed_count": int(row[4]),
            "started_at": str(row[5]),
            "updated_at": str(row[6]),
            "finished_at": row[7],
            "last_error": row[8],
            "recoverable": bool(row[9]),
            "retry_of": row[10],
            "result": result,
            "index_generation": row[12],
            "snapshot_revision": int(row[13]) if row[13] is not None else None,
            "cursor_key": row[14],
            "embedding_config_revision": row[15],
        }
