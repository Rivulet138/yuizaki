from __future__ import annotations

import json
import logging
import sqlite3
import threading
from collections.abc import Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from . import sqlite_operation_store as _sqlite_operation_store
from .backend import MemoryBackendStatus
from .metadata import (
    append_memory_version,
    candidate_tombstone_metadata,
    has_prior_version_snapshot,
    normalize_memory_metadata,
)
from .schema import MemorySearchFilters
from .sqlite_operation_store import (
    SQLiteMemoryOperationMixin,
    _merge_append_only_metadata,
)
from .vector_store import Document, EmbeddingProvider, VectorStore

AuthorityRevisionMismatchError = _sqlite_operation_store.AuthorityRevisionMismatchError

logger = logging.getLogger(__name__)

_APPEND_ONLY_HISTORY_LIMITS = {
    "audit": 100,
    "confidence_history": 50,
    "correction_history": 25,
}






class SQLiteMemoryStore(SQLiteMemoryOperationMixin, VectorStore):
    """SQLite is authoritative; embeddings are a rebuildable in-process index."""

    backend_name = "sqlite"

    def __init__(
        self,
        db_path: str | Path,
        embedding_service: EmbeddingProvider | None = None,
        reranker: Any | None = None,
        reranker_candidate_count: int = 32,
    ):
        super().__init__(
            embedding_service=embedding_service,
            reranker=reranker,
            reranker_candidate_count=reranker_candidate_count,
        )
        self.db_path = Path(db_path).expanduser().resolve()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._db_lock = threading.RLock()
        self._index_ready = False
        self._initialize_database()
        self._migrate_legacy_metadata()
        self._load_documents()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.db_path, timeout=10)
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")
        return connection

    @contextmanager
    def _connection(self):
        connection = self._connect()
        try:
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def _initialize_database(self) -> None:
        with self._db_lock, self._connection() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS memory_documents (
                    id TEXT PRIMARY KEY,
                    text TEXT NOT NULL,
                    metadata_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS memory_authority_state (
                    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                    authority_revision INTEGER NOT NULL DEFAULT 0,
                    active_index_generation TEXT,
                    active_snapshot_revision INTEGER,
                    active_embedding_config_revision TEXT
                )
                """
            )
            connection.execute(
                """
                INSERT OR IGNORE INTO memory_authority_state (singleton, authority_revision)
                VALUES (1, 0)
                """
            )
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS memory_index_rebuild_jobs (
                    job_id TEXT PRIMARY KEY,
                    state TEXT NOT NULL,
                    phase TEXT NOT NULL,
                    total_count INTEGER NOT NULL,
                    processed_count INTEGER NOT NULL,
                    started_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    finished_at TEXT,
                    last_error TEXT,
                    recoverable INTEGER NOT NULL DEFAULT 0,
                    retry_of TEXT,
                    result_json TEXT,
                    index_generation TEXT,
                    snapshot_revision INTEGER,
                    cursor_key TEXT,
                    embedding_config_revision TEXT
                )
                """
            )
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS memory_operations (
                    operation_id TEXT PRIMARY KEY,
                    operation TEXT NOT NULL,
                    document_id TEXT NOT NULL,
                    at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    scope TEXT,
                    workspace_id TEXT,
                    session_id TEXT,
                    reason TEXT,
                    evidence_json TEXT,
                    before_revision INTEGER,
                    after_revision INTEGER,
                    details_json TEXT NOT NULL
                )
                """
            )
            # The UI reads a document's recent history most often, while the
            # global ledger endpoint filters by scope. Keep both hot paths
            # indexed as the append-only table grows.
            connection.execute(
                """
                CREATE INDEX IF NOT EXISTS idx_memory_operations_document_at
                ON memory_operations (document_id, at DESC, operation_id DESC)
                """
            )
            connection.execute(
                """
                CREATE INDEX IF NOT EXISTS idx_memory_operations_scope_at
                ON memory_operations (scope, workspace_id, session_id, at DESC, operation_id DESC)
                """
            )
            # Normalize legacy scope IDs once so exact filtered queries remain
            # compatible with records written before the API trimmed IDs.
            connection.execute(
                "UPDATE memory_operations SET workspace_id = TRIM(workspace_id) "
                "WHERE workspace_id IS NOT NULL"
            )
            connection.execute(
                "UPDATE memory_operations SET session_id = TRIM(session_id) "
                "WHERE session_id IS NOT NULL"
            )
            columns = {
                str(row[1])
                for row in connection.execute("PRAGMA table_info(memory_index_rebuild_jobs)")
            }
            for name, column_type in (
                ("index_generation", "TEXT"),
                ("snapshot_revision", "INTEGER"),
                ("cursor_key", "TEXT"),
                ("embedding_config_revision", "TEXT"),
            ):
                if name not in columns:
                    connection.execute(
                        f"ALTER TABLE memory_index_rebuild_jobs ADD COLUMN {name} {column_type}"
                    )


    def _load_documents(self) -> None:
        with self._db_lock, self._connection() as connection:
            rows = connection.execute(
                "SELECT id, text, metadata_json FROM memory_documents ORDER BY updated_at, id"
            ).fetchall()
        for doc_id, text, metadata_json in rows:
            try:
                metadata = json.loads(metadata_json)
            except (TypeError, json.JSONDecodeError):
                metadata = {}
            super().add_metadata_document(Document(id=str(doc_id), text=str(text), metadata=metadata))

    def _migrate_legacy_metadata(self) -> None:
        with self._db_lock, self._connection() as connection:
            rows = connection.execute("SELECT id, text, metadata_json FROM memory_documents").fetchall()
            migrated = False
            for doc_id, text, metadata_json in rows:
                try:
                    legacy = json.loads(metadata_json)
                except (TypeError, json.JSONDecodeError):
                    legacy = {}
                deleted_candidate = bool(legacy.get("candidate_deleted")) or (
                    bool(legacy.get("candidate")) and legacy.get("review_status") == "deleted"
                )
                normalized = candidate_tombstone_metadata(legacy) if deleted_candidate else normalize_memory_metadata(legacy)
                normalized_text = "" if deleted_candidate else text
                if deleted_candidate:
                    connection.execute(
                        "UPDATE memory_operations SET reason = NULL, evidence_json = NULL, details_json = '{}' WHERE document_id = ?",
                        (doc_id,),
                    )
                if normalized != legacy or normalized_text != text:
                    connection.execute(
                        "UPDATE memory_documents SET text = ?, metadata_json = ? WHERE id = ?",
                        (normalized_text, json.dumps(normalized, ensure_ascii=False, sort_keys=True, default=str), doc_id),
                    )
                    migrated = True
            if migrated:
                self._increment_authority_revision(connection)

    def _persist(self, doc: Document) -> None:
        if doc.metadata.get("candidate_deleted"):
            doc.text = ""
            doc.metadata = candidate_tombstone_metadata(doc.metadata)
        with self._db_lock, self._connection() as connection:
            row = connection.execute(
                "SELECT text, metadata_json FROM memory_documents WHERE id = ?",
                (doc.id,),
            ).fetchone()
            existing = None
            if row is not None and not doc.metadata.get("candidate_deleted"):
                try:
                    existing_metadata = json.loads(row[1])
                except (TypeError, json.JSONDecodeError):
                    existing_metadata = {}
                existing = Document(id=doc.id, text=str(row[0]), metadata=existing_metadata)

            if existing is not None and existing.metadata.get("candidate_deleted"):
                doc.text = ""
                doc.metadata = candidate_tombstone_metadata(existing.metadata)
                existing = None
            metadata = normalize_memory_metadata(doc.metadata)
            if existing is not None:
                metadata = _merge_append_only_metadata(existing.metadata, metadata)
                incoming_audit = metadata.get("audit")
                latest_action = (
                    incoming_audit[-1].get("action")
                    if isinstance(incoming_audit, list)
                    and incoming_audit
                    and isinstance(incoming_audit[-1], dict)
                    else None
                )
                if latest_action != "restore":
                    for lifecycle_key in (
                        "soft_forgotten",
                        "soft_forgotten_at",
                        "soft_forget_turn_id",
                        "superseded_by",
                    ):
                        if lifecycle_key in existing.metadata and lifecycle_key not in metadata:
                            metadata[lifecycle_key] = existing.metadata[lifecycle_key]
                old_revision = int(normalize_memory_metadata(existing.metadata).get("revision", 1))
                if not has_prior_version_snapshot(metadata, revision=old_revision, text=existing.text):
                    metadata = append_memory_version(
                        doc_id=doc.id,
                        old_text=existing.text,
                        old_metadata=existing.metadata,
                        new_metadata=metadata,
                    )
            metadata_json = json.dumps(metadata, ensure_ascii=False, sort_keys=True, default=str)
            connection.execute(
                """
                INSERT INTO memory_documents (id, text, metadata_json, updated_at)
                VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(id) DO UPDATE SET
                    text = excluded.text,
                    metadata_json = excluded.metadata_json,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (doc.id, doc.text, metadata_json),
            )
            if metadata.get("candidate_deleted"):
                connection.execute(
                    "UPDATE memory_operations SET reason = NULL, evidence_json = NULL, details_json = '{}' WHERE document_id = ?",
                    (doc.id,),
                )
            self._increment_authority_revision(connection)
        doc.metadata = metadata

    def add_document(self, doc: Document) -> None:
        with self._db_lock:
            self._persist(doc)
            # The committed SQLite record is authoritative even when embedding fails.
            super().add_metadata_document(doc)
            try:
                super().add_document(doc)
            except Exception as exc:  # noqa: BLE001 - storage is committed; preserve it and expose recoverable index failure
                self._last_index_error = str(exc)
                self._index_errors[doc.id] = str(exc)
                self._index_ready = False
                logger.warning("Memory %s saved; embedding needs retry: %s", doc.id, exc)

    def add_metadata_document(self, doc: Document) -> None:
        with self._db_lock:
            self._persist(doc)
            super().add_metadata_document(doc)
            self._index_ready = False

    def update_metadata(self, doc_id: str, metadata: dict[str, Any]) -> None:
        normalized = normalize_memory_metadata(metadata)
        with self._db_lock:
            with self._connection() as connection:
                row = connection.execute(
                    "SELECT metadata_json FROM memory_documents WHERE id = ?", (doc_id,)
                ).fetchone()
                if row is None:
                    raise KeyError(doc_id)
                existing = json.loads(row[0])
                if existing.get("candidate_deleted"):
                    normalized = candidate_tombstone_metadata(existing)
                connection.execute(
                    "UPDATE memory_documents SET metadata_json = ? WHERE id = ?",
                    (json.dumps(normalized, ensure_ascii=False, sort_keys=True, default=str), doc_id),
                )
                self._increment_authority_revision(connection)
            super().update_metadata(doc_id, normalized)

    def delete_document(self, doc_id: str) -> None:
        with self._db_lock:
            with self._connection() as connection:
                cursor = connection.execute("DELETE FROM memory_documents WHERE id = ?", (doc_id,))
                if cursor.rowcount:
                    self._increment_authority_revision(connection)
            super().delete_document(doc_id)

    def compact_storage(self) -> dict[str, int | str]:
        """Return deleted SQLite pages to disk after an explicit purge."""
        before_bytes = self.db_path.stat().st_size if self.db_path.exists() else 0
        with self._db_lock:
            connection = self._connect()
            try:
                connection.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                connection.execute("VACUUM")
            finally:
                connection.close()
        after_bytes = self.db_path.stat().st_size if self.db_path.exists() else 0
        return {
            "backend": self.backend_name,
            "before_bytes": before_bytes,
            "after_bytes": after_bytes,
            "reclaimed_bytes": max(0, before_bytes - after_bytes),
        }

    def _ensure_index(self) -> None:
        if self._index_ready:
            return
        self._ensure_document_vectors()
        self._index_ready = True

    def rebuild_index(
        self,
        progress_callback: Any | None = None,
        should_cancel: Any | None = None,
    ) -> dict[str, Any]:
        result = super().rebuild_index(
            progress_callback=progress_callback,
            should_cancel=should_cancel,
        )
        self._index_ready = True
        self._index_errors.clear()
        self._last_index_error = None
        return result

    def search(self, query: str, top_k: int = 5, filters: MemorySearchFilters | None = None):
        self._ensure_index()
        return super().search(query=query, top_k=top_k, filters=filters)

    def search_with_rerank(
        self,
        query: str,
        top_k: int = 5,
        memory_types: Sequence[Any] | None = None,
        recency_weight: float = 0.2,
        quality_weight: float = 0.15,
        filters: MemorySearchFilters | None = None,
    ):
        self._ensure_index()
        return super().search_with_rerank(
            query=query,
            top_k=top_k,
            memory_types=memory_types,
            recency_weight=recency_weight,
            quality_weight=quality_weight,
            filters=filters,
        )

    def get_status(self) -> MemoryBackendStatus:
        status = super().get_status()
        metadata = dict(status.metadata or {})
        metadata.update({
            "database_path": str(self.db_path),
            "authority_revision": self.get_authority_revision(),
            # Local vectors are rebuilt in-process, so their generation is
            # deliberately identified as local rather than a durable snapshot.
            "index_generation": f"local:{self._index_generation}",
            "index_snapshot_revision": None,
            "index_ready": self._index_ready and not any(self.get_document_index_status(doc.id) in {"pending", "failed"} for doc in self._docs.values()),
            "pending_index_count": sum(1 for doc in self._docs.values() if self.get_document_index_status(doc.id) in {"pending", "failed"}),
            "last_index_error": getattr(self, "_last_index_error", None),
            "authority": "sqlite",
        })
        return MemoryBackendStatus(
            backend=self.backend_name,
            healthy=True,
            message="SQLite memory saved; index needs recovery" if metadata["pending_index_count"] else "SQLite memory authority ready",
            document_count=len(self._docs),
            metadata=metadata,
        )
