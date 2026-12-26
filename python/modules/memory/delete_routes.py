"""Memory document deletion route registration."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException
from starlette.concurrency import run_in_threadpool

from .payloads import MemoryDocBatchDeletePayload, _normalize_optional_session_id


def register_memory_delete_routes(
  router: APIRouter,
  *,
  list_documents: Callable[..., Any],
  normalize_session_id: Callable[..., str | None],
  ensure_doc_scope_access: Callable[..., None],
  serialize_mutation: Any,
  delete_memory_documents: Callable[..., Any],
  delete_effects: Callable[..., dict[str, Any]],
  compact_storage: Callable[..., Any],
  memory_role_counts: Callable[..., dict[str, int]],
  resolve_memory_role: Callable[..., str],
  count_memory_references: Callable[..., Any] | None,
) -> None:
    @router.post("/docs/batch-delete")
    @serialize_mutation
    async def batch_delete_docs(
      payload: MemoryDocBatchDeletePayload,
      session_id: str | None = None,
    ) -> dict[str, Any]:
      session_id = _normalize_optional_session_id(session_id)
      doc_ids = payload.ids
      documents = await list_documents()
      docs_by_id = {doc.id: doc for doc in documents}
      missing_ids = [doc_id for doc_id in doc_ids if doc_id not in docs_by_id]
      if missing_ids:
        raise HTTPException(
          status_code=404,
          detail={
            "error": "memory_documents_not_found",
            "message": "Some memory documents were not found",
            "missing_count": len(missing_ids),
            "ids": missing_ids[:20],
          },
        )

      for doc_id in doc_ids:
        ensure_doc_scope_access(docs_by_id[doc_id], session_id=session_id)

      cleared_references = await delete_memory_documents(doc_ids)
      return {
        **delete_effects('deleted'),
        "ids": doc_ids,
        "deleted_count": len(doc_ids),
        "memory_role_counts": memory_role_counts([docs_by_id[doc_id] for doc_id in doc_ids]),
        "cleared_message_references": cleared_references,
        "storage": await compact_storage(),
      }

    @router.post("/docs/delete-preview")
    async def preview_delete_docs(
      payload: MemoryDocBatchDeletePayload,
      session_id: str | None = None,
    ) -> dict[str, Any]:
      session_id = _normalize_optional_session_id(session_id)
      doc_ids = payload.ids
      documents = await list_documents()
      docs_by_id = {doc.id: doc for doc in documents}
      missing_ids = [doc_id for doc_id in doc_ids if doc_id not in docs_by_id]
      if missing_ids:
        raise HTTPException(
          status_code=404,
          detail={
            'error': 'memory_documents_not_found',
            'message': 'Some memory documents were not found',
            'missing_count': len(missing_ids),
            'ids': missing_ids[:20],
          },
        )
      for doc_id in doc_ids:
        ensure_doc_scope_access(docs_by_id[doc_id], session_id=session_id)
      candidate_count = sum(1 for doc_id in doc_ids if (docs_by_id[doc_id].metadata or {}).get('candidate'))
      hard_delete_count = len(doc_ids) - candidate_count
      reference_count = 0
      reference_counter = count_memory_references
      if reference_counter is not None and doc_ids:
        reference_count = int(await run_in_threadpool(lambda: reference_counter(doc_ids)))
      return {
        'status': 'preview',
        'ids': doc_ids,
        'total_count': len(doc_ids),
        'memory_role_counts': memory_role_counts([docs_by_id[doc_id] for doc_id in doc_ids]),
        'review_only_count': sum(
          1 for doc_id in doc_ids
          if resolve_memory_role(docs_by_id[doc_id].metadata or {}) == 'tool_permission'
        ),
        'hard_delete_count': hard_delete_count,
        'candidate_tombstone_count': candidate_count,
        'affected_message_count': reference_count,
        'effects': {
          'authority_store': 'delete_or_tombstone',
          'index': 'entries_removed',
          'chat_references': 'cleared' if reference_count else 'unchanged',
          'recoverable': False,
          'prefetch': 'revision_invalidated',
          'chat_history': 'unchanged',
          'summaries': 'unchanged',
          'backups': 'unchanged',
        },
      }

    @router.delete("/docs/{doc_id:path}")
    @serialize_mutation
    async def delete_doc(doc_id: str, session_id: str | None = None) -> dict[str, Any]:
      session_id = _normalize_optional_session_id(session_id)
      documents = await list_documents()
      existing = next((doc for doc in documents if doc.id == doc_id), None)
      if existing is None:
        raise HTTPException(status_code=404, detail="memory document not found")
      ensure_doc_scope_access(existing, session_id=session_id)
      cleared_references = await delete_memory_documents([doc_id])
      return {
        **delete_effects('deleted'),
        "id": doc_id,
        "cleared_message_references": cleared_references,
        "storage": await compact_storage(),
      }
