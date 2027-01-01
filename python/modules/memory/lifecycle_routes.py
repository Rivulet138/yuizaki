"""Memory document lifecycle mutation routes."""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException

from .metadata import normalize_memory_metadata
from .payloads import MemoryRollbackPayload, MemorySoftForgetPayload
from .vector_store import Document


def register_memory_lifecycle_routes(
  router: APIRouter,
  *,
  list_documents: Callable[[], Awaitable[list[Document]]],
  ensure_doc_scope_access: Callable[..., None],
  write_memory_document: Callable[[Document], Awaitable[None]],
  serialize_mutation: Callable[[Callable[..., Any]], Callable[..., Any]],
  append_audit: Callable[..., None],
) -> Callable[[str, MemorySoftForgetPayload], Awaitable[dict[str, Any]]]:
  @router.post("/docs/{doc_id:path}/soft-forget")
  @serialize_mutation
  async def soft_forget_doc(doc_id: str, payload: MemorySoftForgetPayload) -> dict[str, Any]:
    """Hide a memory without deleting its immutable record or provenance."""
    documents = await list_documents()
    existing = next((doc for doc in documents if doc.id == doc_id), None)
    if existing is None:
      raise HTTPException(status_code=404, detail="memory document not found")
    ensure_doc_scope_access(existing, session_id=payload.session_id)
    metadata = dict(existing.metadata or {})
    now = datetime.now(UTC).isoformat()
    metadata['soft_forgotten'] = True
    metadata['soft_forgotten_at'] = now
    if payload.turn_id:
      metadata['soft_forget_turn_id'] = payload.turn_id
    append_audit(metadata, action='soft_forget', reason=payload.reason or 'conversational_soft_forget', before={'text': existing.text})
    await write_memory_document(Document(id=doc_id, text=existing.text, metadata=metadata))
    return {'status': 'soft_forgotten', 'id': doc_id, 'action': 'soft_forget'}

  @router.post("/docs/{doc_id:path}/restore")
  @serialize_mutation
  async def restore_doc(doc_id: str, payload: MemorySoftForgetPayload) -> dict[str, Any]:
    documents = await list_documents()
    existing = next((doc for doc in documents if doc.id == doc_id), None)
    if existing is None:
      raise HTTPException(status_code=404, detail="memory document not found")
    ensure_doc_scope_access(existing, session_id=payload.session_id)
    if (existing.metadata or {}).get('candidate_deleted'):
      raise HTTPException(status_code=409, detail="permanently deleted memory cannot be restored")
    metadata = dict(existing.metadata or {})
    if not metadata.get('soft_forgotten'):
      return {'status': 'active', 'id': doc_id, 'action': 'restore', 'changed': False}
    metadata.pop('soft_forgotten', None)
    metadata.pop('soft_forgotten_at', None)
    metadata.pop('soft_forget_turn_id', None)
    append_audit(metadata, action='restore', reason=payload.reason or 'memory_restore')
    await write_memory_document(Document(id=doc_id, text=existing.text, metadata=metadata))
    return {'status': 'active', 'id': doc_id, 'action': 'restore', 'changed': True}

  @router.post("/docs/{doc_id:path}/rollback")
  @serialize_mutation
  async def rollback_doc(doc_id: str, payload: MemoryRollbackPayload) -> dict[str, Any]:
    """Restore a retained snapshot by appending a new revision."""
    documents = await list_documents()
    existing = next((doc for doc in documents if doc.id == doc_id), None)
    if existing is None:
      raise HTTPException(status_code=404, detail="memory document not found")
    ensure_doc_scope_access(existing, session_id=payload.session_id)

    current_metadata = normalize_memory_metadata(existing.metadata)
    current_revision = int(current_metadata.get("revision", 1))
    if payload.revision == current_revision:
      return {
        "status": "active",
        "id": doc_id,
        "action": "rollback",
        "changed": False,
        "revision": current_revision,
      }

    history = current_metadata.get("version_history")
    snapshots = history if isinstance(history, list) else []
    snapshot = next(
      (
        item for item in reversed(snapshots)
        if isinstance(item, dict) and item.get("revision") == payload.revision
      ),
      None,
    )
    if snapshot is None or not isinstance(snapshot.get("metadata"), dict):
      raise HTTPException(
        status_code=404,
        detail={
          "error": "memory_revision_not_found",
          "revision": payload.revision,
          "retained_revisions": [
            item.get("revision") for item in snapshots if isinstance(item, dict)
          ],
          "truncated_count": int(current_metadata.get("version_history_truncated", 0) or 0),
        },
      )

    restored_text = str(snapshot.get("text") or "").strip()
    if not restored_text:
      raise HTTPException(status_code=409, detail="memory revision contains no text")
    restored_metadata = dict(snapshot["metadata"])
    restored_metadata["version_history"] = snapshots
    if current_metadata.get("version_history_truncated"):
      restored_metadata["version_history_truncated"] = current_metadata["version_history_truncated"]
    for history_key in ("audit", "confidence_history", "correction_history"):
      if history_key in current_metadata:
        restored_metadata[history_key] = current_metadata[history_key]
    for lifecycle_key in (
      "soft_forgotten", "soft_forgotten_at", "soft_forget_turn_id", "superseded_by",
      "candidate_deleted", "candidate_deleted_at",
    ):
      if lifecycle_key in current_metadata:
        restored_metadata[lifecycle_key] = current_metadata[lifecycle_key]
    current_review_status = str(current_metadata.get("review_status") or "").strip().lower()
    if current_review_status in {"deleted", "rejected"}:
      restored_metadata["review_status"] = current_review_status
      for review_key in ("reviewed_at", "review_reason"):
        if review_key in current_metadata:
          restored_metadata[review_key] = current_metadata[review_key]
    append_audit(
      restored_metadata,
      action="rollback",
      reason=payload.reason or "user_requested_rollback",
      before={"revision": current_revision, "text": existing.text},
    )
    await write_memory_document(Document(id=doc_id, text=restored_text, metadata=restored_metadata))
    return {
      "status": "rolled_back",
      "id": doc_id,
      "action": "rollback",
      "changed": True,
      "restored_revision": payload.revision,
      "revision": current_revision + 1,
    }

  return soft_forget_doc
