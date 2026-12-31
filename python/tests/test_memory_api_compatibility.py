from __future__ import annotations

import pytest
from _memory_operation_support import _Embedding
from fastapi import FastAPI
from fastapi.testclient import TestClient
from modules.memory.backend import MemorySearchIncompleteError
from modules.memory.routes import (
    MemoryState,
    create_memory_router,
)
from modules.memory.vector_store import VectorStore


class _DedupeScanIncompleteStore(VectorStore):
    """Backend double: duplicate evidence is incomplete before any write."""

    def search_with_rerank(self, **kwargs):
        raise MemorySearchIncompleteError(
            requested_count=1,
            selected_ids=[],
            scanned_count=32,
            rejected_count=32,
            scan_limit=32,
        )


def test_rebuild_job_is_restored_as_interrupted_after_restart() -> None:
    class RebuildStore(VectorStore):
        persisted = None
        dirty = False

        def load_latest_rebuild_job(self):
            return {"job_id": "job-1", "state": "running", "phase": "indexing", "total_count": 10}

        def persist_rebuild_job(self, snapshot):
            self.persisted = snapshot

        def mark_index_dirty(self):
            self.dirty = True

    store = RebuildStore(embedding_service=_Embedding())
    state = MemoryState(store=store)

    create_memory_router(state)

    assert state.rebuild_job is not None
    assert state.rebuild_job.state == "interrupted"
    assert state.rebuild_job.recoverable is True
    assert state.status == "error"
    assert store.dirty is True
    assert store.persisted["state"] == "interrupted"


def test_feedback_updates_existing_memory_metadata() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state))
    client = TestClient(app)
    created = client.post('/memory/docs', json={'text': 'User prefers quiet notifications', 'dedupe': False})
    assert created.status_code == 200
    doc_id = created.json()['id']

    response = client.post(f'/memory/docs/{doc_id}/feedback', json={'feedback': 'helpful'})

    assert response.status_code == 200
    assert response.json()['counts'] == {'helpful': 1}
    doc = next(doc for doc in state.store.list_documents() if doc.id == doc_id)
    assert doc.metadata['recall_feedback']['summary'] == {'helpful': 1}


@pytest.mark.parametrize(
    ("path", "payload"),
    [
        (
            "/memory/docs",
            {"text": "dedupe scan incomplete", "scope": "workspace", "workspace_id": "ws-1"},
        ),
        (
            "/memory/memory/add",
            {"text": "dedupe scan incomplete", "scope": "workspace", "workspace_id": "ws-1"},
        ),
    ],
)
def test_dedupe_incomplete_fails_closed_without_writing(path: str, payload: dict[str, object]) -> None:
    state = MemoryState(store=_DedupeScanIncompleteStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state, get_active_workspace_id=lambda: "ws-1"))
    client = TestClient(app)
    before = state.store.list_documents()

    response = client.post(path, json=payload)

    assert response.status_code == 503
    detail = response.json()["detail"]
    assert detail["error"] == "memory_dedupe_incomplete"
    assert detail["complete"] is False
    assert state.store.list_documents() == before


def test_compatibility_add_memory_keeps_filter_and_shared_metadata() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state))
    client = TestClient(app)

    skipped = client.post(
        "/memory/memory/add",
        json={
            "text": "过于短暂的上下文",
            "importance": 0.2,
            "scope": "workspace",
            "workspace_id": "ws-1",
        },
    )
    assert skipped.status_code == 200
    assert skipped.json()["skipped"] is True

    created = client.post(
        "/memory/memory/add",
        json={
            "text": "用户偏好低打扰的通知",
            "importance": 0.8,
            "memory_role": "user_fact",
            "scope": "workspace",
            "workspace_id": "ws-1",
            "dedupe": False,
        },
    )
    assert created.status_code == 200
    assert created.json()["memory_role"] == "user_fact"

    docs = client.get("/memory/docs", params={"workspace_id": "ws-1"})
    assert docs.status_code == 200
    assert len(docs.json()["docs"]) == 1
    assert docs.json()["docs"][0]["metadata"]["memory_role"] == "user_fact"


def test_old_memory_query_aliases_are_not_registered() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state))
    client = TestClient(app)

    assert client.post("/memory/query", json={"query": "本地偏好"}).status_code == 200
    assert client.post("/memory/rag/query", json={"query": "本地偏好"}).status_code == 404
    assert client.get("/api/memory/pipeline/query", params={"query": "本地偏好"}).status_code == 404
