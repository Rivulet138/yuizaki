"""Lock indexed retrieval projection and fallback behavior."""
from __future__ import annotations

import threading
from unittest.mock import Mock

import pytest
from modules.memory.backend import MemorySearchIncompleteError
from modules.memory.indexed_backend import IndexedMemoryBackend
from modules.memory.schema import MemorySearchFilters
from modules.memory.vector_store import Document


@pytest.fixture(params=["search", "search_with_rerank"])
def retrieval(request):
    backend = IndexedMemoryBackend.__new__(IndexedMemoryBackend)
    backend.authority = Mock()
    backend.index = Mock()
    backend._index_dirty = False
    backend._mutation_lock = threading.RLock()
    method = request.param
    kwargs = {
        "query": "synthetic",
        "top_k": 3,
        "filters": MemorySearchFilters(scope="workspace", workspace_id="A"),
    }
    if method == "search_with_rerank":
        kwargs.update(memory_types=["fact"], recency_weight=0.3, quality_weight=0.4)
    return backend, method, kwargs


def document(doc_id="current", **metadata):
    return Document(doc_id, "authoritative body", {
        "scope": "workspace", "workspace_id": "A", "type": "fact", **metadata,
    })


def test_projects_authority_documents_preserving_index_scores_order_and_arguments(retrieval):
    backend, method, kwargs = retrieval
    first, second = document("first"), document("second")
    backend.authority.list_documents.return_value = [second, first]
    indexed = getattr(backend.index, method)
    indexed.return_value = [(Document("first", "stale body", {}), 0.7), (second, 0.2)]
    lock = backend._mutation_lock

    result = getattr(backend, method)(**kwargs)

    assert result == [(first, 0.7), (second, 0.2)]
    assert result[0][0] is first
    indexed.assert_called_once_with(**kwargs)
    getattr(backend.authority, method).assert_not_called()
    assert backend._index_dirty is False
    assert backend._mutation_lock is lock


@pytest.mark.parametrize("reason", ["dirty", "empty", "index_error", "missing", "hidden", "scope"])
def test_falls_back_to_authority_and_only_marks_stale_results_dirty(retrieval, reason):
    backend, method, kwargs = retrieval
    current = document()
    backend.authority.list_documents.return_value = [current]
    indexed = getattr(backend.index, method)
    indexed.return_value = [(current, 0.7)]
    expected = [(document("fallback"), 0.9)]
    authority_search = getattr(backend.authority, method)
    authority_search.return_value = expected
    if reason == "dirty":
        backend._index_dirty = True
    elif reason == "empty":
        indexed.return_value = []
    elif reason == "index_error":
        indexed.side_effect = RuntimeError("index unavailable")
    elif reason == "missing":
        backend.authority.list_documents.return_value = []
    elif reason == "hidden":
        current.metadata["candidate_deleted"] = True
    elif reason == "scope":
        current.metadata["workspace_id"] = "B"

    assert getattr(backend, method)(**kwargs) is expected
    authority_search.assert_called_once_with(**kwargs)
    assert backend._index_dirty is (reason in {"dirty", "missing", "hidden", "scope"})
    if reason == "dirty":
        indexed.assert_not_called()
    else:
        indexed.assert_called_once_with(**kwargs)
    if reason in {"dirty", "empty", "index_error"}:
        backend.authority.list_documents.assert_not_called()


def test_authority_projection_errors_propagate_without_dirtying_index(retrieval):
    backend, method, kwargs = retrieval
    getattr(backend.index, method).return_value = [(document(), 0.7)]
    error = RuntimeError("authority unavailable")
    backend.authority.list_documents.side_effect = error

    with pytest.raises(RuntimeError) as caught:
        getattr(backend, method)(**kwargs)

    assert caught.value is error
    assert backend._index_dirty is False
    getattr(backend.authority, method).assert_not_called()


def test_authority_search_incomplete_error_propagates_unchanged(retrieval):
    backend, method, kwargs = retrieval
    getattr(backend.index, method).return_value = []
    error = MemorySearchIncompleteError(
        requested_count=3, selected_ids=[], scanned_count=2, rejected_count=2, scan_limit=2,
    )
    getattr(backend.authority, method).side_effect = error

    with pytest.raises(MemorySearchIncompleteError) as caught:
        getattr(backend, method)(**kwargs)

    assert caught.value is error
    assert backend._index_dirty is False


def test_rerank_rejects_authority_memory_types_outside_request():
    backend = IndexedMemoryBackend.__new__(IndexedMemoryBackend)
    backend.authority = Mock()
    backend.index = Mock()
    backend._index_dirty = False
    current = document(type="other")
    backend.authority.list_documents.return_value = [current]
    backend.index.search_with_rerank.return_value = [(current, 0.7)]
    backend.authority.search_with_rerank.return_value = []

    assert backend.search_with_rerank("synthetic", memory_types=["fact"]) == []
    assert backend._index_dirty is True
    backend.authority.search_with_rerank.assert_called_once_with(
        query="synthetic", top_k=5, memory_types=["fact"], recency_weight=0.2,
        quality_weight=0.15, filters=None,
    )
