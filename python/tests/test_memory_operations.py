from __future__ import annotations

import sqlite3
from pathlib import Path

from _memory_operation_support import _Embedding
from fastapi import FastAPI
from fastapi.testclient import TestClient
from modules.memory.indexed_backend import IndexedMemoryBackend
from modules.memory.operations import MemoryOperationLog, new_operation
from modules.memory.routes import MemoryState, create_memory_router
from modules.memory.sqlite_store import SQLiteMemoryStore
from modules.memory.vector_store import Document, VectorStore


def test_operation_log_is_bounded_and_newest_first() -> None:
    log = MemoryOperationLog(max_operations=100)
    for index in range(105):
        log.append(new_operation(operation="create", document_id=f"doc-{index}"))

    operations = log.list(limit=200)
    assert len(operations) == 100
    assert operations[0]["document_id"] == "doc-104"


def test_operation_log_normalizes_scope_ids() -> None:
    log = MemoryOperationLog()
    log.append(
        new_operation(
            operation="create",
            document_id="doc-1",
            workspace_id=" ws-1 ",
            session_id=" session-1 ",
        )
    )

    operations = log.list(workspace_id="ws-1", session_id="session-1")
    assert len(operations) == 1
    assert operations[0]["workspace_id"] == "ws-1"
    assert operations[0]["session_id"] == "session-1"


def test_sqlite_operation_ledger_survives_restart(tmp_path: Path) -> None:
    db_path = tmp_path / "memory.sqlite"
    store = SQLiteMemoryStore(db_path, embedding_service=_Embedding())
    document = Document(
        id="doc-1",
        text="用户喜欢安静的通知",
        metadata={"scope": "workspace", "workspace_id": "ws-1", "layer": "profile"},
    )
    store.add_document(document)
    operation = new_operation(
        operation="create",
        document_id=document.id,
        scope="workspace",
        workspace_id="ws-1",
        reason="manual_capture",
        evidence={"source_id": "turn-1"},
        after_revision=1,
    )
    store.record_operation(operation)

    restarted = SQLiteMemoryStore(db_path, embedding_service=_Embedding())
    operations = restarted.list_operations(document_id=document.id, workspace_id="ws-1")
    assert operations[0]["operation_id"] == operation.operation_id
    assert operations[0]["reason"] == "manual_capture"
    assert operations[0]["evidence"] == {"source_id": "turn-1"}


def test_sqlite_operation_ledger_creates_history_indexes(tmp_path: Path) -> None:
    db_path = tmp_path / "memory.sqlite"
    SQLiteMemoryStore(db_path, embedding_service=_Embedding())

    with sqlite3.connect(db_path) as connection:
        indexes = {
            str(row[1])
            for row in connection.execute("PRAGMA index_list(memory_operations)")
        }

    assert indexes == {
        "idx_memory_operations_document_at",
        "idx_memory_operations_scope_at",
        "sqlite_autoindex_memory_operations_1",
    }


def test_sqlite_operation_ledger_keeps_scoped_queries_exact(tmp_path: Path) -> None:
    store = SQLiteMemoryStore(tmp_path / "memory.sqlite", embedding_service=_Embedding())
    store.record_operation(
        new_operation(
            operation="update",
            document_id="legacy-doc",
            scope="workspace",
            reason="unscoped_legacy_event",
        )
    )
    store.record_operation(
        new_operation(
            operation="update",
            document_id="workspace-doc",
            scope="workspace",
            workspace_id="ws-1",
            reason="scoped_event",
        )
    )

    operations = store.list_operations(scope="workspace", workspace_id="ws-1")
    assert [item["document_id"] for item in operations] == ["workspace-doc"]


def test_indexed_backend_delegates_operation_ledger_to_authority() -> None:
    class Authority:
        def __init__(self) -> None:
            self.recorded = []

        def record_operation(self, operation) -> None:
            self.recorded.append(operation)

        def list_operations(self, **kwargs):
            return [{"operation_id": "op-1", **kwargs}]

    authority = Authority()
    backend = IndexedMemoryBackend.__new__(IndexedMemoryBackend)
    backend.authority = authority
    operation = new_operation(operation="create", document_id="doc-1")

    backend.record_operation(operation)
    assert authority.recorded == [operation]
    assert backend.list_operations(document_id="doc-1", limit=1) == [
        {"operation_id": "op-1", "document_id": "doc-1", "scope": None,
         "workspace_id": None, "session_id": None, "limit": 1}
    ]


def test_sqlite_operation_ledger_migrates_legacy_scope_id_whitespace(tmp_path: Path) -> None:
    db_path = tmp_path / "memory.sqlite"
    SQLiteMemoryStore(db_path, embedding_service=_Embedding())
    with sqlite3.connect(db_path) as connection:
        connection.execute(
            """
            INSERT INTO memory_operations (
                operation_id, operation, document_id, at, actor, scope,
                workspace_id, session_id, reason, evidence_json,
                before_revision, after_revision, details_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "legacy-op",
                "update",
                "legacy-doc",
                "2026-01-01T00:00:00Z",
                "legacy",
                "session",
                " ws-1 ",
                " session-1 ",
                "legacy event",
                None,
                None,
                None,
                "{}",
            ),
        )

    restarted = SQLiteMemoryStore(db_path, embedding_service=_Embedding())
    operations = restarted.list_operations(
        scope="session",
        workspace_id="ws-1",
        session_id="session-1",
    )
    assert [item["operation_id"] for item in operations] == ["legacy-op"]
    assert operations[0]["workspace_id"] == "ws-1"
    assert operations[0]["session_id"] == "session-1"


def test_operations_endpoint_defaults_to_workspace_scope() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state))
    client = TestClient(app)

    created = client.post(
        "/memory/docs",
        json={
            "text": "workspace fact",
            "scope": "workspace",
            "workspace_id": "ws-1",
            "dedupe": False,
        },
    )
    assert created.status_code == 200
    response = client.get("/memory/operations", params={"workspace_id": "ws-1"})
    assert response.status_code == 200
    payload = response.json()
    assert payload["scope"] == "workspace"
    assert payload["count"] == 1
    assert payload["operations"][0]["operation"] == "create"


def test_correction_is_recorded_as_a_correction_operation() -> None:
    state = MemoryState(store=VectorStore(embedding_service=_Embedding()))
    app = FastAPI()
    app.include_router(create_memory_router(state))
    client = TestClient(app)

    created = client.post(
        "/memory/docs",
        json={
            "text": "用户喜欢安静的通知",
            "scope": "workspace",
            "workspace_id": "ws-1",
            "dedupe": False,
        },
    )
    assert created.status_code == 200
    doc_id = created.json()["id"]

    corrected = client.post(
        f"/memory/docs/{doc_id}/correction",
        json={"text": "用户喜欢低打扰的通知", "reason": "用户明确更正"},
    )
    assert corrected.status_code == 200

    response = client.get(
        "/memory/operations",
        params={"document_id": doc_id, "workspace_id": "ws-1"},
    )
    assert response.status_code == 200
    operations = response.json()["operations"]
    assert [item["operation"] for item in operations[:2]] == ["correction", "create"]
