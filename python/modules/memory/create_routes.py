"""Memory document creation routes."""
from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException

from .payloads import MemoryAddPayload, MemoryDocPayload
from .vector_store import Document


def register_memory_create_routes(
  router: APIRouter,
  *,
  list_documents: Callable[[], Awaitable[Sequence[Document]]],
  ensure_doc_scope_access: Callable[..., None],
  serialize_mutation: Callable[[Callable[..., Any]], Callable[..., Any]],
  validate_write_scope: Callable[..., None],
  payload_to_dict: Callable[[Any], dict[str, Any]],
  prepare_new_memory: Callable[..., tuple[Document, dict[str, Any]]],
  run_dedupe_search: Callable[..., Awaitable[list[dict[str, Any]]]],
  coerce_unit: Callable[[Any, float], float],
  coerce_importance: Callable[[Any], float],
  write_memory_document: Callable[[Document], Awaitable[None]],
  write_effects: Callable[[str], dict[str, Any]],
) -> Callable[[MemoryDocPayload], Awaitable[dict[str, Any]]]:
  @router.post("/docs")
  @serialize_mutation
  async def add_doc(payload: MemoryDocPayload) -> dict[str, Any]:
    try:
      validate_write_scope(payload.scope, payload.session_id)
    except ValueError as exc:
      raise HTTPException(status_code=400, detail=str(exc)) from exc
    payload_dict = payload_to_dict(payload)
    doc_id = str(payload_dict.get("id") or f"doc_{uuid4().hex}")
    if payload.id is not None:
      documents = await list_documents()
      existing = next((doc for doc in documents if doc.id == doc_id), None)
      if existing is not None:
        ensure_doc_scope_access(existing, session_id=payload.session_id)
        existing_metadata = dict(existing.metadata or {})
        review_status = str(existing_metadata.get('review_status') or '').strip().lower()
        if (
          existing_metadata.get('candidate')
          or existing_metadata.get('candidate_deleted')
          or existing_metadata.get('candidate_id')
          or existing_metadata.get('review_required')
          or review_status in {'pending', 'approved', 'rejected', 'deleted'}
        ):
          raise HTTPException(
            status_code=409,
            detail={
              'error': 'memory_candidate_id_collision',
              'message': 'Review candidate documents cannot be replaced through the create endpoint',
              'id': doc_id,
              'review_status': review_status or None,
            },
          )
    text = str(payload_dict.get("text") or "")
    document, info = prepare_new_memory(payload_dict, doc_id=doc_id, text=text)
    if payload.dedupe:
      candidates = await run_dedupe_search(
        text=text,
        layer=str(info["layer"]),
        scope=str(info["scope"]),
        workspace_id=info["workspace_id"],
        session_id=payload_dict.get("session_id"),
        memory_role=str(info["memory_role"]),
        threshold=coerce_unit(payload.dedupe_threshold, 0.92),
      )
      if candidates:
        return {"status": "duplicate_candidates", "skipped": True, "id": doc_id, "duplicate_candidates": candidates}
    await write_memory_document(document)
    return {"status": "ok", "id": doc_id, **write_effects(doc_id)}

  @router.post("/memory/add")
  @serialize_mutation
  async def add_memory(payload: MemoryAddPayload) -> dict[str, Any]:
    """Add typed memory with importance filtering (Week 1 Task 1.3)"""
    try:
      validate_write_scope(payload.scope, payload.session_id)
    except ValueError as exc:
      raise HTTPException(status_code=400, detail=str(exc)) from exc
    payload_dict = payload_to_dict(payload)
    text = payload.text.strip()
    if not text:
      raise HTTPException(status_code=400, detail="text is required")

    importance = coerce_importance(payload_dict.get("importance", 0.5))

    # Filter low-importance memories
    if importance < 0.3:
      return {"skipped": True, "reason": "low_importance", "threshold": 0.3}

    document, info = prepare_new_memory(payload_dict, doc_id=str(uuid4()), text=str(text))
    if payload.dedupe:
      candidates = await run_dedupe_search(
        text=str(text),
        layer=str(info['layer']),
        scope=str(info['scope']),
        workspace_id=info['workspace_id'],
        session_id=payload_dict.get('session_id'),
        memory_role=str(info['memory_role']),
        threshold=coerce_unit(payload.dedupe_threshold, 0.92),
      )
      if candidates:
        return {
          "status": "duplicate_candidates",
          "skipped": True,
          "reason": "similar_memory_exists",
          "duplicate_candidates": candidates,
          "layer": info['layer'],
          "scope": info['scope'],
          "importance": importance,
        }

    await write_memory_document(document)

    return {"status": "ok", "id": document.id, "type": info['type'], "memory_role": info['memory_role'], "layer": info['layer'], "scope": info['scope'], "importance": info['importance'], **write_effects(document.id)}

  return add_doc
