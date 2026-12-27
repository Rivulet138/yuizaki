"""Indexed memory query and health-reporting mixin."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import Any

from .backend import MemoryBackendStatus
from .indexed_retrieval import retrieve_authoritative_results
from .schema import MemorySearchFilters
from .vector_store import Document

logger = logging.getLogger(__name__)


class IndexedMemoryQueryMixin:
    def search(
        self,
        query: str,
        top_k: int = 5,
        filters: MemorySearchFilters | None = None,
    ) -> list[tuple[Document, float]]:
        return retrieve_authoritative_results(
            authority=self.authority,
            index_dirty=self._index_dirty,
            search_index=lambda: self._best_effort_index(
                "search",
                lambda: self.index.search(query=query, top_k=top_k, filters=filters),
            ),
            search_authority=lambda: self.authority.search(
                query=query, top_k=top_k, filters=filters,
            ),
            mark_index_dirty=self.mark_index_dirty,
            logger=logger,
            stale_message="Memory index returned stale or hidden documents; using SQLite authority",
            filters=filters,
        )

    def search_with_rerank(
        self,
        query: str,
        top_k: int = 5,
        memory_types: Sequence[Any] | None = None,
        recency_weight: float = 0.2,
        quality_weight: float = 0.15,
        filters: MemorySearchFilters | None = None,
    ) -> list[tuple[Document, float]]:
        return retrieve_authoritative_results(
            authority=self.authority,
            index_dirty=self._index_dirty,
            search_index=lambda: self._best_effort_index(
                "search_with_rerank",
                lambda: self.index.search_with_rerank(
                    query=query,
                    top_k=top_k,
                    memory_types=memory_types,
                    recency_weight=recency_weight,
                    quality_weight=quality_weight,
                    filters=filters,
                ),
            ),
            search_authority=lambda: self.authority.search_with_rerank(
                query=query,
                top_k=top_k,
                memory_types=memory_types,
                recency_weight=recency_weight,
                quality_weight=quality_weight,
                filters=filters,
            ),
            mark_index_dirty=self.mark_index_dirty,
            logger=logger,
            stale_message="Memory index rerank returned stale or hidden documents; using SQLite authority",
            filters=filters,
            memory_types=memory_types,
        )

    def get_score_components(
        self,
        query: str,
        doc_id: str,
        recency_weight: float,
        quality_weight: float,
    ) -> dict[str, float] | None:
        for backend in (self.index, self.authority):
            getter = getattr(backend, "get_score_components", None)
            if not callable(getter):
                continue
            components = getter(query, doc_id, recency_weight, quality_weight)
            if isinstance(components, dict):
                return {
                    str(key): float(value)
                    for key, value in components.items()
                    if isinstance(value, (int, float))
                }
        return None

    def get_status(self) -> MemoryBackendStatus:
        authority_status = self.authority.get_status()
        index_status = self._best_effort_index("status", self.index.get_status)
        index_available = bool(index_status and index_status.healthy)
        authority_documents = self.authority.list_documents()
        expected_index_count = len(authority_documents)
        actual_index_count = index_status.document_count if index_status else None
        id_set_in_sync: bool | None = None
        if index_available:
            list_document_ids = getattr(self.index, "list_document_ids", None)
            if callable(list_document_ids):
                indexed_ids = self._best_effort_index("list_ids_for_status", list_document_ids)
            else:
                indexed_documents = self._best_effort_index("list_for_status", self.index.list_documents)
                indexed_ids = (
                    {document.id for document in indexed_documents}
                    if indexed_documents is not None
                    else None
                )
            if indexed_ids is not None:
                authority_ids = {document.id for document in authority_documents}
                id_set_in_sync = authority_ids == set(indexed_ids)
                if not id_set_in_sync:
                    self._index_dirty = True
        if index_available and actual_index_count != expected_index_count:
            self._index_dirty = True
        index_healthy = index_available and not self._index_dirty
        read_generation = getattr(self.authority, "get_active_index_generation", None)
        active_generation = read_generation() if callable(read_generation) else None
        active_generation = active_generation if isinstance(active_generation, dict) else {}
        return MemoryBackendStatus(
            backend=self.backend_name,
            healthy=authority_status.healthy,
            message=(
                "SQLite authority ready; Qdrant index ready"
                if index_healthy
                else "SQLite authority ready; Qdrant index unavailable or out of sync and can be rebuilt"
            ),
            document_count=authority_status.document_count,
            metadata={
                "authority": authority_status.backend,
                "authority_revision": (authority_status.metadata or {}).get("authority_revision"),
                "index_generation": active_generation.get("generation"),
                "index_snapshot_revision": active_generation.get("snapshot_revision"),
                "index": index_status.backend if index_status else self.index.backend_name,
                "index_healthy": index_healthy,
                "index_dirty": self._index_dirty,
                "expected_index_count": expected_index_count,
                "actual_index_count": actual_index_count,
                "id_set_in_sync": id_set_in_sync,
                "index_metadata": index_status.metadata if index_status else None,
            },
        )
