"""Index rebuild and checkpoint lifecycle mixin."""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Callable, Sequence
from copy import deepcopy
from typing import Any, cast

from .vector_store import Document, _raise_if_rebuild_cancelled

logger = logging.getLogger(__name__)


class IndexedMemoryRebuildMixin:
    def _embedding_config_revision(self) -> str:
        embedding_service = getattr(self.index, "_embedding_service", None)
        model = getattr(embedding_service, "model", None)
        payload = {
            "backend": str(getattr(self.index, "backend_name", type(self.index).__name__)),
            "collection": str(getattr(self.index, "collection_name", "")),
            "embedding_class": (
                f"{type(embedding_service).__module__}.{type(embedding_service).__qualname__}"
                if embedding_service is not None
                else ""
            ),
            "embedding_model": str(
                getattr(embedding_service, "_model_name", "")
                or getattr(model, "name_or_path", "")
            ),
        }
        encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        return hashlib.sha256(encoded).hexdigest()

    def get_rebuild_checkpoint_context(self) -> dict[str, Any] | None:
        raw_get_revision = getattr(self.authority, "get_authority_revision", None)
        list_page = getattr(self.authority, "list_documents_page", None)
        list_ids = getattr(self.authority, "list_document_ids", None)
        activate = getattr(self.authority, "activate_index_generation", None)
        if not all(callable(method) for method in (raw_get_revision, list_page, list_ids, activate)):
            return None
        get_revision = cast(Callable[[], int], raw_get_revision)
        generation_writer = getattr(self.index, "add_document_for_generation", None)
        generation_ids = getattr(self.index, "get_rebuild_generation_ids", None)
        return {
            "snapshot_revision": int(get_revision()),
            "embedding_config_revision": self._embedding_config_revision(),
            "durable_resume": bool(
                getattr(self.index, "supports_durable_rebuild_checkpoint", False)
                and callable(generation_writer)
                and callable(generation_ids)
            ),
        }

    def _rebuild_index_from_checkpoint(
        self,
        *,
        snapshot_revision: int,
        index_generation: str,
        cursor_key: str | None,
        embedding_config_revision: str,
        processed_count: int,
        checkpoint_callback: Callable[[str, int, int, str], None] | None,
        progress_callback: Callable[[int, int, str], None] | None,
        should_cancel: Callable[[], bool] | Any | None,
    ) -> dict[str, Any]:
        raw_get_revision = getattr(self.authority, "get_authority_revision", None)
        raw_list_page = getattr(self.authority, "list_documents_page", None)
        raw_list_ids = getattr(self.authority, "list_document_ids", None)
        raw_activate = getattr(self.authority, "activate_index_generation", None)
        if not all(
            callable(method)
            for method in (raw_get_revision, raw_list_page, raw_list_ids, raw_activate)
        ):
            raise RuntimeError("memory authority does not support rebuild checkpoints")
        get_revision = cast(Callable[[], int], raw_get_revision)
        list_page = cast(
            Callable[[int, str | None, int], list[Document]],
            raw_list_page,
        )
        list_ids = cast(Callable[[int], list[str]], raw_list_ids)
        activate = cast(Callable[[str, int, str], None], raw_activate)
        if int(get_revision()) != snapshot_revision:
            list_page(snapshot_revision, cursor_key, 1)
        if self._embedding_config_revision() != embedding_config_revision:
            raise RuntimeError("memory embedding configuration changed during index rebuild")

        authority_ids = list_ids(snapshot_revision)
        authority_id_set = set(authority_ids)
        total = len(authority_ids)
        indexed_count = 0
        current_cursor = cursor_key
        generation_writer = getattr(self.index, "add_document_for_generation", None)
        generation_ids_reader = getattr(self.index, "get_rebuild_generation_ids", None)
        write_generation = (
            cast(Callable[[Document, str], None], generation_writer)
            if callable(generation_writer)
            else None
        )
        read_generation_ids = (
            cast(Callable[[str], set[str]], generation_ids_reader)
            if callable(generation_ids_reader)
            else None
        )
        generation_aware = write_generation is not None and read_generation_ids is not None
        if current_cursor is not None:
            expected_prefix = {doc_id for doc_id in authority_ids if doc_id <= current_cursor}
            indexed_prefix = (
                set(read_generation_ids(index_generation))
                if read_generation_ids is not None
                else set()
            )
            if not generation_aware or not expected_prefix.issubset(indexed_prefix):
                current_cursor = None
                indexed_count = 0
                if checkpoint_callback is not None:
                    checkpoint_callback("", 0, total, "resetting")
            else:
                indexed_count = len(expected_prefix)
        _raise_if_rebuild_cancelled(
            should_cancel,
            processed=indexed_count,
            total=total,
            phase="indexing",
        )
        while True:
            page = list_page(snapshot_revision, current_cursor, 64)
            if not page:
                break
            for document in page:
                if write_generation is not None and read_generation_ids is not None:
                    write_generation(deepcopy(document), index_generation)
                else:
                    self.index.add_document(deepcopy(document))
                indexed_count += 1
                current_cursor = document.id
                if checkpoint_callback is not None:
                    checkpoint_callback(current_cursor, indexed_count, total, "indexing")
                if progress_callback is not None:
                    progress_callback(indexed_count, total, "indexing")
                _raise_if_rebuild_cancelled(
                    should_cancel,
                    processed=indexed_count,
                    total=total,
                    phase="indexing",
                )

        with self._mutation_lock:
            if int(get_revision()) != snapshot_revision:
                list_page(snapshot_revision, current_cursor, 1)
            list_document_ids = getattr(self.index, "list_document_ids", None)
            if callable(list_document_ids):
                index_id_reader = cast(Callable[[], Sequence[str] | set[str]], list_document_ids)
                stale_ids = set(index_id_reader()) - authority_id_set
            else:
                stale_ids = {
                    document.id
                    for document in self.index.list_documents()
                    if document.id not in authority_id_set
                }
            for deleted_count, doc_id in enumerate(stale_ids, start=1):
                _raise_if_rebuild_cancelled(
                    should_cancel,
                    processed=deleted_count - 1,
                    total=len(stale_ids),
                    phase="deleting_stale",
                )
                self.index.delete_document(doc_id)
                if progress_callback is not None:
                    progress_callback(deleted_count, len(stale_ids), "deleting_stale")
            indexed_ids = (
                set(read_generation_ids(index_generation))
                if read_generation_ids is not None and write_generation is not None
                else {document.id for document in self.index.list_documents()}
            )
            if indexed_ids != authority_id_set:
                raise RuntimeError("memory index generation does not match authority manifest")
            activate(index_generation, snapshot_revision, embedding_config_revision)
            self._index_dirty = False

        if progress_callback is not None:
            progress_callback(indexed_count, total, "complete")
        return {
            "status": "rebuilt",
            "backend": self.backend_name,
            "authority": self.authority.backend_name,
            "index": self.index.backend_name,
            "document_count": total,
            "indexed_count": indexed_count,
            "skipped_count": 0,
            "index_generation": index_generation,
            "snapshot_revision": snapshot_revision,
            "embedding_config_revision": embedding_config_revision,
        }

    def rebuild_index(
        self,
        progress_callback: Callable[[int, int, str], None] | None = None,
        should_cancel: Callable[[], bool] | Any | None = None,
        *,
        snapshot_revision: int | None = None,
        index_generation: str | None = None,
        cursor_key: str | None = None,
        embedding_config_revision: str | None = None,
        processed_count: int = 0,
        checkpoint_callback: Callable[[str, int, int, str], None] | None = None,
    ) -> dict[str, Any]:
        self._index_dirty = True
        try:
            if (
                snapshot_revision is not None
                and index_generation
                and embedding_config_revision
                and self.get_rebuild_checkpoint_context() is not None
            ):
                return self._rebuild_index_from_checkpoint(
                    snapshot_revision=snapshot_revision,
                    index_generation=index_generation,
                    cursor_key=cursor_key,
                    embedding_config_revision=embedding_config_revision,
                    processed_count=processed_count,
                    checkpoint_callback=checkpoint_callback,
                    progress_callback=progress_callback,
                    should_cancel=should_cancel,
                )
            with self._mutation_lock:
                authority_documents = self.authority.list_documents()
            snapshot_by_id = {document.id: document for document in authority_documents}
            total = len(authority_documents)
            indexed_count = 0
            _raise_if_rebuild_cancelled(should_cancel, processed=0, total=total, phase="indexing")
            for document in authority_documents:
                # Re-read under the mutation lock so an edit that races the
                # embedding pass is noticed without holding the lock during
                # provider/index I/O. The final reconcile closes any later
                # write window before clearing the dirty flag.
                with self._mutation_lock:
                    current_document = next(
                        (item for item in self.authority.list_documents() if item.id == document.id),
                        None,
                    )
                if current_document is None:
                    continue
                self.index.add_document(deepcopy(current_document))
                with self._mutation_lock:
                    latest_document = next(
                        (item for item in self.authority.list_documents() if item.id == document.id),
                        None,
                    )
                if latest_document is not None and latest_document != current_document:
                    self.index.add_document(deepcopy(latest_document))
                indexed_count += 1
                if progress_callback is not None:
                    progress_callback(indexed_count, total, "indexing")
                _raise_if_rebuild_cancelled(
                    should_cancel,
                    processed=indexed_count,
                    total=total,
                    phase="indexing",
                )

            # Serialize only the short final reconcile with mutations. Queries
            # continue using the authority while the index is marked dirty.
            with self._mutation_lock:
                current_documents = self.authority.list_documents()
                changed_documents = [
                    document
                    for document in current_documents
                    if snapshot_by_id.get(document.id) != document
                ]
                for reconciled_count, document in enumerate(changed_documents, start=1):
                    _raise_if_rebuild_cancelled(
                        should_cancel,
                        processed=reconciled_count - 1,
                        total=len(changed_documents),
                        phase="reconciling",
                    )
                    self.index.add_document(deepcopy(document))
                    if progress_callback is not None:
                        progress_callback(reconciled_count, len(changed_documents), "reconciling")
                    _raise_if_rebuild_cancelled(
                        should_cancel,
                        processed=reconciled_count,
                        total=len(changed_documents),
                        phase="reconciling",
                    )

                current_ids = {document.id for document in current_documents}
                indexed_documents = self.index.list_documents()
                stale_documents = [document for document in indexed_documents if document.id not in current_ids]
                for deleted_count, document in enumerate(stale_documents, start=1):
                    _raise_if_rebuild_cancelled(
                        should_cancel,
                        processed=deleted_count - 1,
                        total=len(stale_documents),
                        phase="deleting_stale",
                    )
                    self.index.delete_document(document.id)
                    if progress_callback is not None:
                        progress_callback(deleted_count, len(stale_documents), "deleting_stale")
                self._index_dirty = False
        except Exception:
            self._index_dirty = True
            raise
        if progress_callback is not None:
            progress_callback(indexed_count, total, "complete")
        return {
            "status": "rebuilt",
            "backend": self.backend_name,
            "authority": self.authority.backend_name,
            "index": self.index.backend_name,
            "document_count": len(authority_documents),
            "indexed_count": indexed_count,
            "skipped_count": 0,
        }
