from __future__ import annotations

from _memory_operation_support import _Embedding
from fastapi import FastAPI
from fastapi.testclient import TestClient
from modules.memory.operations import new_operation
from modules.memory.routes import MemoryState, create_memory_router
from modules.memory.schema import MemorySearchFilters
from modules.memory.vector_store import Document, VectorStore, is_memory_recallable


def test_operations_scope_does_not_promote_unscoped_legacy_events() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    state.operation_log.append(
        new_operation(
            operation="update",
            document_id="other-workspace-doc",
            scope="workspace",
            reason="legacy_event_without_workspace",
        )
    )
    app = FastAPI()
    app.include_router(
        create_memory_router(state, get_active_workspace_id=lambda: "ws-active")
    )
    client = TestClient(app)

    response = client.get(
        "/memory/operations",
        params={
            "document_id": "other-workspace-doc",
            "workspace_id": "ws-active",
        },
    )
    assert response.status_code == 200
    assert response.json()["count"] == 0


def test_session_memory_mutations_require_owning_session() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state, get_active_workspace_id=lambda: "ws-1"))
    client = TestClient(app)

    created = client.post(
        "/memory/docs",
        json={
            "text": "只属于会话一的偏好",
            "scope": "session",
            "workspace_id": "ws-1",
            "session_id": "session-1",
            "dedupe": False,
        },
    )
    assert created.status_code == 200
    doc_id = created.json()["id"]

    for path, method, payload in [
        (f"/memory/docs/{doc_id}", "put", {"text": "错误会话不能改"}),
        (f"/memory/docs/{doc_id}/soft-forget", "post", {}),
        (f"/memory/docs/{doc_id}/feedback", "post", {"feedback": "helpful"}),
        (f"/memory/docs/{doc_id}/correction", "post", {"text": "错误会话不能改"}),
        (f"/memory/docs/{doc_id}", "delete", None),
    ]:
        response = getattr(client, method)(path, params={"session_id": "session-2"}, json=payload) if payload is not None else getattr(client, method)(path, params={"session_id": "session-2"})
        assert response.status_code == 403, (path, response.text)
        assert response.json()["detail"]["error"] == "session_mismatch"

    preview = client.post(
        "/memory/docs/delete-preview",
        params={"session_id": "session-2"},
        json={"ids": [doc_id]},
    )
    assert preview.status_code == 403

    batch = client.post(
        "/memory/docs/batch-delete",
        params={"session_id": "session-2"},
        json={"ids": [doc_id]},
    )
    assert batch.status_code == 403

    forgotten = client.post(
        f"/memory/docs/{doc_id}/soft-forget",
        json={"session_id": "session-1", "reason": "test"},
    )
    assert forgotten.status_code == 200
    updated = client.put(
        f"/memory/docs/{doc_id}",
        json={"text": "会话一可以修改", "session_id": "session-1"},
    )
    assert updated.status_code == 200
    restored = client.post(
        f"/memory/docs/{doc_id}/restore",
        json={"session_id": "session-1"},
    )
    assert restored.status_code == 200


def test_workspace_memory_keeps_legacy_mutation_behavior() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state, get_active_workspace_id=lambda: "ws-1"))
    client = TestClient(app)
    created = client.post(
        "/memory/docs",
        json={"text": "workspace mutation", "scope": "workspace", "workspace_id": "ws-1", "dedupe": False},
    )
    assert created.status_code == 200
    doc_id = created.json()["id"]
    response = client.post(f"/memory/docs/{doc_id}/soft-forget", json={"reason": "legacy"})
    assert response.status_code == 200


def test_session_scope_reads_require_session_id() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state))
    client = TestClient(app)

    read_requests = [
        client.get("/memory/docs", params={"scope": "session"}),
        client.get("/memory/export", params={"scope": "session"}),
        client.get("/memory/overview", params={"scope": "session"}),
        client.get("/memory/candidates", params={"scope": "session"}),
        client.post(
            "/memory/maintenance/preview",
            json={"scope": "session"},
        ),
        client.post(
            "/memory/query",
            json={"query": "会话记忆", "scope": "session"},
        ),
    ]

    assert [response.status_code for response in read_requests] == [400] * len(read_requests)
    assert all(response.json()["detail"] == "session_id is required for session scope" for response in read_requests)


def test_session_scope_writes_require_session_id() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state))
    client = TestClient(app)

    direct = client.post(
        "/memory/docs",
        json={"text": "无 owner 的会话记忆", "scope": "session", "dedupe": False},
    )
    compatibility = client.post(
        "/memory/memory/add",
        json={"text": "无 owner 的兼容记忆", "scope": "session", "importance": 0.8, "dedupe": False},
    )
    imported = client.post(
        "/memory/import",
        json={
            "format": "yuizaki-memory-export",
            "version": 1,
            "scope": "session",
            "docs": [{"text": "无 owner 的导入记忆"}],
        },
    )

    assert [response.status_code for response in (direct, compatibility, imported)] == [400, 400, 400]
    assert all(response.json()["detail"] == "session_id is required for session scope" for response in (direct, compatibility, imported))


def test_session_ids_are_normalized_across_memory_boundaries() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state, get_active_workspace_id=lambda: "ws-1"))
    client = TestClient(app)

    created = client.post(
        "/memory/docs",
        json={
            "text": "带空白的会话记忆",
            "scope": "session",
            "workspace_id": " ws-1 ",
            "session_id": " session-1 ",
            "dedupe": False,
        },
    )
    assert created.status_code == 200
    doc_id = created.json()["id"]

    docs = client.get(
        "/memory/docs",
        params={"scope": "session", "workspace_id": " ws-1 ", "session_id": " session-1 "},
    )
    assert docs.status_code == 200
    assert len(docs.json()["docs"]) == 1
    metadata = docs.json()["docs"][0]["metadata"]
    assert metadata["session_id"] == "session-1"
    assert metadata["workspace_id"] == "ws-1"

    operations = client.get(
        "/memory/operations",
        params={"scope": "session", "workspace_id": " ws-1 ", "session_id": " session-1 "},
    )
    assert operations.status_code == 200
    assert operations.json()["session_id"] == "session-1"
    assert operations.json()["count"] == 1

    query = client.post(
        "/memory/query",
        json={
            "query": "带空白的会话记忆",
            "scope": "session",
            "workspace_id": " ws-1 ",
            "session_id": " session-1 ",
        },
    )
    assert query.status_code == 200
    assert query.json()["results"]

    updated = client.put(
        f"/memory/docs/{doc_id}",
        json={"text": "规范化后的会话记忆", "session_id": " session-1 "},
    )
    assert updated.status_code == 200
    forgotten = client.post(
        f"/memory/docs/{doc_id}/soft-forget",
        json={"session_id": " session-1 ", "reason": "test"},
    )
    assert forgotten.status_code == 200
    restored = client.post(
        f"/memory/docs/{doc_id}/restore",
        json={"session_id": " session-1 "},
    )
    assert restored.status_code == 200

    exported = client.get(
        "/memory/export",
        params={"scope": "session", "workspace_id": " ws-1 ", "session_id": " session-1 "},
    )
    assert exported.status_code == 200
    assert exported.json()["session_id"] == "session-1"


def test_candidates_default_to_workspace_without_leaking_session_memory() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state, get_active_workspace_id=lambda: "ws-1"))
    client = TestClient(app)

    created = client.post(
        "/memory/memory/add",
        json={
            "text": "会话权限候选",
            "scope": "session",
            "workspace_id": "ws-1",
            "session_id": "session-1",
            "memory_role": "tool_permission",
            "importance": 0.9,
            "dedupe": False,
        },
    )
    assert created.status_code == 200

    default_scope = client.get("/memory/candidates")
    assert default_scope.status_code == 200
    assert default_scope.json()["count"] == 0

    owning_session = client.get(
        "/memory/candidates",
        params={"scope": "session", "session_id": "session-1", "workspace_id": "ws-1"},
    )
    assert owning_session.status_code == 200
    assert owning_session.json()["count"] == 1


def test_backend_scope_filter_normalizes_legacy_ids() -> None:
    document = Document(
        id="legacy-session-doc",
        text="旧格式 session 记忆",
        metadata={"scope": "session", "session_id": " session-1 ", "workspace_id": " ws-1 "},
    )
    filters = MemorySearchFilters(
        scope="session",
        session_id=" session-1 ",
        workspace_id=" ws-1 ",
    )
    assert is_memory_recallable(document, filters=filters)


def test_session_import_preserves_soft_forgotten_state() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state, get_active_workspace_id=lambda: "ws-1"))
    client = TestClient(app)

    imported = client.post(
        "/memory/import",
        json={
            "format": "yuizaki-memory-export",
            "version": 1,
            "scope": "session",
            "workspace_id": "ws-1",
            "session_id": "session-1",
            "docs": [{
                "id": "forgotten-import",
                "text": "导入后仍应停止召回",
                "metadata": {"soft_forgotten": True},
            }],
        },
    )
    assert imported.status_code == 200
    assert imported.json()["imported_count"] == 1
    assert imported.json()["restored_soft_forgotten_count"] == 1
    assert imported.json()["skipped_count"] == 0

    active = client.get(
        "/memory/docs",
        params={"scope": "session", "workspace_id": "ws-1", "session_id": "session-1"},
    )
    assert active.status_code == 200
    assert active.json()["docs"] == []

    forgotten = client.get(
        "/memory/docs",
        params={
            "scope": "session",
            "workspace_id": "ws-1",
            "session_id": "session-1",
            "include_state": "forgotten",
        },
    )
    assert forgotten.status_code == 200
    assert [doc["id"] for doc in forgotten.json()["docs"]] == ["forgotten-import"]
