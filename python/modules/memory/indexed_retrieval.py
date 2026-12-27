"""Project index hits through durable authority and select retrieval fallbacks."""
from __future__ import annotations

import logging
from collections.abc import Callable, Sequence
from typing import Any

from .backend import MemoryBackend
from .schema import MemorySearchFilters
from .vector_store import Document, is_memory_recallable


def retrieve_authoritative_results(
    *,
    authority: MemoryBackend,
    index_dirty: bool,
    search_index: Callable[[], list[tuple[Document, float]] | None],
    search_authority: Callable[[], list[tuple[Document, float]]],
    mark_index_dirty: Callable[[], None],
    logger: logging.Logger,
    stale_message: str,
    filters: MemorySearchFilters | None = None,
    memory_types: Sequence[Any] | None = None,
) -> list[tuple[Document, float]]:
    if index_dirty:
        return search_authority()
    indexed = search_index()
    if not indexed:
        return search_authority()

    authority_by_id = {document.id: document for document in authority.list_documents()}
    authoritative = [
        (authority_by_id[document.id], score)
        for document, score in indexed
        if document.id in authority_by_id
        and is_memory_recallable(
            authority_by_id[document.id],
            filters=filters,
            memory_types=memory_types,
        )
    ]
    if len(authoritative) < len(indexed):
        mark_index_dirty()
        logger.warning(stale_message)
        return search_authority()
    return authoritative
