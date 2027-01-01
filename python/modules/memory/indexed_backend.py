from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from copy import deepcopy
from typing import Any, cast

from .backend import MemoryBackend
from .indexed_query import IndexedMemoryQueryMixin
from .indexed_rebuild import IndexedMemoryRebuildMixin
from .operations import MemoryOperation
from .vector_store import Document
from .vector_store import (
    MemoryIndexRebuildCancelled as _MemoryIndexRebuildCancelled,
)

logger = logging.getLogger(__name__)
MemoryIndexRebuildCancelled = _MemoryIndexRebuildCancelled


class IndexedMemoryBackend(IndexedMemoryQueryMixin, IndexedMemoryRebuildMixin):
    """Keep durable memory in one authority and use a replaceable search index."""

    backend_name = "sqlite+qdrant"

    def __init__(self, authority: MemoryBackend, index: MemoryBackend):
        self.authority = authority
        self.index = index
        self._index_dirty = False
        self._startup_index_ids: set[str] | None = None
        self._mutation_lock = threading.RLock()
        self._initialize_index_state()
        if not self._index_dirty:
            self._remove_orphaned_index_entries()

    def _initialize_index_state(self) -> None:
        get_revision = getattr(self.authority, "get_authority_revision", None)
        get_active = getattr(self.authority, "get_active_index_generation", None)
        if not callable(get_revision) or not callable(get_active):
            return
        revision_reader = cast(Callable[[], int], get_revision)
        active_reader = cast(Callable[[], dict[str, Any] | None], get_active)
        revision = int(revision_reader())
        active = active_reader()
        if revision == 0 and active is None:
            return
        if not isinstance(active, dict):
            self._index_dirty = True
            return
        self._index_dirty = not (
            int(str(active.get("snapshot_revision", -1))) == revision
            and str(active.get("embedding_config_revision") or "")
            == self._embedding_config_revision()
        )
        if self._index_dirty:
            return
        list_ids = getattr(self.authority, "list_document_ids", None)
        read_manifest = getattr(self.index, "get_index_manifest", None)
        read_generation_ids = getattr(self.index, "get_rebuild_generation_ids", None)
        generation = str(active.get("generation") or "")
        if callable(list_ids) and (callable(read_manifest) or callable(read_generation_ids)) and generation:
            try:
                manifest_reader = cast(Callable[[int], list[str]], list_ids)
                authority_ids = set(manifest_reader(revision))
                if callable(read_manifest):
                    index_manifest_reader = cast(
                        Callable[[str], tuple[set[str], set[str]]],
                        read_manifest,
                    )
                    indexed_ids, all_index_ids = index_manifest_reader(generation)
                    self._startup_index_ids = set(all_index_ids)
                else:
                    generation_reader = cast(Callable[[str], set[str]], read_generation_ids)
                    indexed_ids = set(generation_reader(generation))
                self._index_dirty = indexed_ids != authority_ids
            except Exception as exc:  # noqa: BLE001
                self._index_dirty = True
                logger.warning("Memory index generation validation failed; using SQLite authority: %s", exc)

    def _remove_orphaned_index_entries(self) -> None:
        authority_ids = {document.id for document in self.authority.list_documents()}
        startup_index_ids = self._startup_index_ids
        self._startup_index_ids = None
        if startup_index_ids is not None:
            indexed_ids = startup_index_ids
        else:
            list_document_ids = getattr(self.index, "list_document_ids", None)
            if callable(list_document_ids):
                indexed_ids = set(self._best_effort_index("list_ids", list_document_ids) or ())
            else:
                indexed_documents = self._best_effort_index("list", self.index.list_documents) or []
                indexed_ids = {document.id for document in indexed_documents}
        for doc_id in indexed_ids - authority_ids:
            self._sync_index("delete_orphan", lambda stale_id=doc_id: self.index.delete_document(stale_id))

    def _best_effort_index(self, operation: str, callback: Callable[[], Any]) -> Any | None:
        try:
            return callback()
        except Exception as exc:  # noqa: BLE001
            logger.warning("Memory index %s failed; SQLite authority remains valid: %s", operation, exc)
            return None

    def _prepare_authority_mutation(self) -> int | None:
        get_revision = getattr(self.authority, "get_authority_revision", None)
        get_active = getattr(self.authority, "get_active_index_generation", None)
        if not callable(get_revision) or not callable(get_active):
            return None
        revision_reader = cast(Callable[[], int], get_revision)
        active_reader = cast(Callable[[], dict[str, Any] | None], get_active)
        revision = int(revision_reader())
        active = active_reader()
        if revision == 0 and active is None:
            return revision
        if not isinstance(active, dict) or (
            int(str(active.get("snapshot_revision", -1))) != revision
            or str(active.get("embedding_config_revision") or "")
            != self._embedding_config_revision()
        ):
            self._index_dirty = True
        return revision

    def _sync_index(
        self,
        operation: str,
        callback: Callable[[], Any],
        *,
        previous_revision: int | None = None,
    ) -> None:
        try:
            callback()
            if previous_revision is None or self._index_dirty:
                return
            get_revision = getattr(self.authority, "get_authority_revision", None)
            get_active = getattr(self.authority, "get_active_index_generation", None)
            activate = getattr(self.authority, "activate_index_generation", None)
            if not all(callable(method) for method in (get_revision, get_active, activate)):
                return
            revision_reader = cast(Callable[[], int], get_revision)
            active_reader = cast(Callable[[], dict[str, Any] | None], get_active)
            activate_generation = cast(Callable[[str, int, str], None], activate)
            applied_revision = int(revision_reader())
            if applied_revision not in {previous_revision, previous_revision + 1}:
                self._index_dirty = True
                return
            active = active_reader()
            generation = (
                str(active.get("generation"))
                if isinstance(active, dict) and active.get("generation")
                else "live"
            )
            activate_generation(generation, applied_revision, self._embedding_config_revision())
        except Exception as exc:  # noqa: BLE001
            self._index_dirty = True
            logger.warning("Memory index %s failed; SQLite authority remains valid: %s", operation, exc)

    def _write_index_document(self, doc: Document) -> None:
        # Projections may mutate their inputs; authority objects stay private.
        doc = deepcopy(doc)
        if doc.metadata.get("candidate_deleted"):
            # Erase the old payload before any fallible empty-body embedding.
            self.index.delete_document(doc.id)
        writer = getattr(self.index, "add_document_for_generation", None)
        get_active = getattr(self.authority, "get_active_index_generation", None)
        if callable(writer) and callable(get_active):
            active = get_active()
            generation = (
                str(active.get("generation"))
                if isinstance(active, dict) and active.get("generation")
                else "live"
            )
            writer(doc, generation)
            return
        self.index.add_document(doc)

    def add_document(self, doc: Document) -> None:
        with self._mutation_lock:
            previous_revision = self._prepare_authority_mutation()
            self.authority.add_document(doc)
            self._sync_index(
                "add",
                lambda: self._write_index_document(doc),
                previous_revision=previous_revision,
            )

    def add_metadata_document(self, doc: Document) -> None:
        with self._mutation_lock:
            previous_revision = self._prepare_authority_mutation()
            self.authority.add_metadata_document(doc)
            self._sync_index(
                "add_metadata",
                lambda: self._write_index_document(doc),
                previous_revision=previous_revision,
            )

    def update_metadata(self, doc_id: str, metadata: dict[str, Any]) -> None:
        with self._mutation_lock:
            previous_revision = self._prepare_authority_mutation()
            self.authority.update_metadata(doc_id, metadata)
            document = next(item for item in self.authority.list_documents() if item.id == doc_id)
            self._sync_index(
                "update_metadata",
                lambda: (
                    self._write_index_document(document)
                    if document.metadata.get("candidate_deleted")
                    else self.index.update_metadata(doc_id, deepcopy(document.metadata))
                ),
                previous_revision=previous_revision,
            )

    def delete_document(self, doc_id: str) -> None:
        with self._mutation_lock:
            previous_revision = self._prepare_authority_mutation()
            self.authority.delete_document(doc_id)
            self._sync_index(
                "delete",
                lambda: self.index.delete_document(doc_id),
                previous_revision=previous_revision,
            )

    def get_index_cleanup_status(self) -> str:
        """Read local projection confirmation without contacting the index.

        Dirty is conservatively pending, even if caused by another mutation.
        A successful existing rebuild confirms the projection again.
        """
        return "pending" if self._index_dirty else "complete"

    def get_document_index_status(self, doc_id: str) -> str:
        get_status = getattr(self.authority, "get_document_index_status", None)
        if callable(get_status) and get_status(doc_id) == "excluded":
            return "excluded"
        return "failed" if self._index_dirty else "indexed"

    def list_documents(self) -> list[Document]:
        return self.authority.list_documents()

    def record_operation(self, operation: MemoryOperation) -> None:
        """Persist lifecycle operations in the durable memory authority.

        The search index is a replaceable projection and must never own the
        operation ledger.  Indexed backends therefore forward this call to
        the authority so the ledger survives index rebuilds and restarts.
        """
        recorder = getattr(self.authority, "record_operation", None)
        if not callable(recorder):
            raise TypeError("memory authority does not support operation recording")
        cast(Callable[[MemoryOperation], None], recorder)(operation)

    def clear_document_payloads(self, document_id: str) -> None:
        clear = getattr(self.authority, "clear_document_payloads", None)
        if callable(clear):
            clear(document_id)

    def list_operations(
        self,
        *,
        document_id: str | None = None,
        scope: str | None = None,
        workspace_id: str | None = None,
        session_id: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        """Read lifecycle operations from the durable memory authority."""
        reader = getattr(self.authority, "list_operations", None)
        if not callable(reader):
            raise TypeError("memory authority does not support operation listing")
        operation_reader = cast(Callable[..., list[dict[str, Any]]], reader)
        return operation_reader(
            document_id=document_id,
            scope=scope,
            workspace_id=workspace_id,
            session_id=session_id,
            limit=limit,
        )

    def persist_rebuild_job(self, snapshot: dict[str, Any]) -> None:
        persist = getattr(self.authority, "persist_rebuild_job", None)
        if callable(persist):
            persist(snapshot)

    def load_latest_rebuild_job(self) -> dict[str, Any] | None:
        load = getattr(self.authority, "load_latest_rebuild_job", None)
        if not callable(load):
            return None
        result = load()
        return result if isinstance(result, dict) else None

    def mark_index_dirty(self) -> None:
        self._index_dirty = True
