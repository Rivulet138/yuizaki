from __future__ import annotations

import pytest
from _memory_operation_support import _Embedding
from fastapi import FastAPI
from fastapi.testclient import TestClient
from modules.memory.backend import MemorySearchIncompleteError
from modules.memory.routes import (
    MemoryState,
    create_memory_pipeline_router,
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


def test_legacy_rag_query_alias_is_explicitly_deprecated() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state))
    client = TestClient(app)

    response = client.post("/memory/rag/query", json={"query": "本地偏好"})

    assert response.status_code == 200
    assert response.headers["deprecation"] == "true"
    assert response.headers["link"] == '</memory/query>; rel="successor-version"'


def test_pipeline_query_adapter_is_explicitly_deprecated() -> None:
    app = FastAPI()
    received: dict[str, object] = {}

    def query_handler(**kwargs):
        received.update(kwargs)
        return {"query": kwargs["query"], "results": []}

    app.include_router(
        create_memory_pipeline_router(
            query_handler,
        )
    )
    client = TestClient(app)

    response = client.get("/api/memory/pipeline/query", params={"query": "旧客户端查询"})

    assert response.status_code == 200
    assert response.json() == {"query": "旧客户端查询", "results": []}
    assert response.headers["deprecation"] == "true"
    assert response.headers["link"] == '</memory/query>; rel="successor-version"'

    normalized = client.get(
        "/api/memory/pipeline/query",
        params={"query": "会话记忆", "scope": " session ", "session_id": " session-1 "},
    )
    assert normalized.status_code == 200
    assert received["scope"] == "session"
    assert received["session_id"] == "session-1"

    missing_session = client.get(
        "/api/memory/pipeline/query",
        params={"query": "会话记忆", "scope": "session"},
    )
    assert missing_session.status_code == 400
    assert missing_session.json()["detail"] == "session_id is required for session scope"
