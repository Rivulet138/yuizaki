"""Memory feedback and review lifecycle route registration."""
from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException

from .metadata import is_auto_admitted_candidate
from .payloads import (
  MemoryCorrectionPayload,
  MemoryDocUpdatePayload,
  MemoryFeedbackPayload,
  MemoryReviewPayload,
)
from .route_state import MemoryState
from .vector_store import Document


def register_memory_review_routes(
  router: APIRouter,
  state: MemoryState,
  *,
  normalize_session_id: Callable[..., str | None],
  require_session_id: Callable[..., None],
  validate_scope: Callable[..., str | None],
  resolve_request_workspace_id: Callable[..., str | None],
  run_store_call: Callable[..., Any],
  ensure_doc_scope_access: Callable[..., None],
  record_operation: Callable[..., Any],
  update_doc_impl: Callable[..., Any],
  write_memory_document: Callable[..., Any],
  doc_matches_scope: Callable[..., bool],
  append_audit: Callable[..., Any],
  serialize_mutation: Any,
) -> None:
    @router.post("/docs/{doc_id:path}/feedback")
    @serialize_mutation
    async def feedback_doc(doc_id: str, payload: MemoryFeedbackPayload) -> dict[str, Any]:
      """Record recall feedback without changing memory text or revision."""
      documents = await run_store_call(state.store.list_documents)
      existing = next((doc for doc in documents if doc.id == doc_id), None)
      if existing is None:
        raise HTTPException(status_code=404, detail="memory document not found")
      ensure_doc_scope_access(existing, session_id=payload.session_id)
      metadata = dict(existing.metadata or {})
      summary = metadata.get('recall_feedback')
      summary = dict(summary) if isinstance(summary, dict) else {}
      counts = summary.get('summary') or summary.get('counts')
      counts = dict(counts) if isinstance(counts, dict) else {}
      counts[payload.feedback] = int(counts.get(payload.feedback, 0) or 0) + 1
      summary['summary'] = {str(key): max(0, int(value or 0)) for key, value in counts.items()}
      summary.pop('counts', None)
      events = summary.get('events')
      events = list(events) if isinstance(events, list) else []
      events.append({'feedback': payload.feedback, 'at': datetime.now(UTC).isoformat()})
      summary['events'] = events[-50:]
      metadata['recall_feedback'] = summary
      updater = getattr(state.store, 'update_metadata', None)
      if not callable(updater):
        raise HTTPException(status_code=501, detail='memory backend does not support metadata feedback')
      await _run_store_call(updater, doc_id, metadata)
      updated = Document(id=existing.id, text=existing.text, metadata=metadata)
      await record_operation(
        operation='feedback',
        document_id=doc_id,
        document=updated,
        previous=existing,
        reason=f'recall_{payload.feedback}',
        details={'feedback': payload.feedback},
      )
      return {'status': 'recorded', 'id': doc_id, 'feedback': payload.feedback, 'counts': summary['summary']}

    @router.post("/docs/{doc_id:path}/correction")
    @serialize_mutation
    async def correct_doc(doc_id: str, payload: MemoryCorrectionPayload) -> dict[str, Any]:
      """Apply a conversational correction while retaining origin provenance and audit history."""
      result = await update_doc_impl(doc_id, MemoryDocUpdatePayload(
        text=payload.text.strip(),
        edit_reason=payload.reason or 'conversational_correction',
        turn_id=payload.turn_id,
        session_id=payload.session_id,
        evidence=payload.evidence,
        confidence=payload.confidence,
      ), audit_action='correction')
      result['action'] = 'correction'
      return result

    @router.post("/docs/{doc_id:path}/review")
    @serialize_mutation
    async def review_doc(doc_id: str, payload: MemoryReviewPayload) -> dict[str, Any]:
      """Approve or reject a review-only candidate without changing provenance."""
      documents = await run_store_call(state.store.list_documents)
      existing = next((doc for doc in documents if doc.id == doc_id), None)
      if existing is None:
        raise HTTPException(status_code=404, detail="memory document not found")
      ensure_doc_scope_access(existing, session_id=payload.session_id)
      metadata = dict(existing.metadata or {})
      if not metadata.get('candidate'):
        raise HTTPException(status_code=409, detail="memory document is not a review candidate")
      review_status = str(metadata.get('review_status') or '').lower()
      if metadata.get('candidate_deleted') or review_status in {'deleted', 'rejected'}:
        detail = "deleted memory candidate cannot be reviewed" if review_status == 'deleted' or metadata.get('candidate_deleted') else "rejected memory candidate cannot be reviewed"
        raise HTTPException(status_code=409, detail=detail)
      now = datetime.now(UTC).isoformat()
      metadata['review_status'] = 'approved' if payload.decision == 'approve' else 'rejected'
      metadata['reviewed_at'] = now
      metadata['review_reason'] = payload.reason
      append_audit(metadata, action=f"review_{payload.decision}", reason=payload.reason)
      await write_memory_document(Document(id=doc_id, text=existing.text, metadata=metadata))
      return {'status': metadata['review_status'], 'id': doc_id}

    @router.get("/candidates")
    async def list_memory_candidates(
      status: str | None = None,
      scope: str | None = None,
      workspace_id: str | None = None,
      session_id: str | None = None,
    ) -> dict[str, Any]:
      """List review candidates for the active memory scope.

      Candidates are separate from recallable documents. The UI must not infer
      review state from confidence alone because low-quality active memories and
      review-only candidates have different lifecycle rules.
      """
      session_id = normalize_session_id(session_id)
      requested = str(status or 'pending').strip().lower()
      if requested not in {'pending', 'approved', 'rejected', 'deleted', 'all'}:
        raise HTTPException(status_code=400, detail='unsupported candidate status')
      try:
        resolved_scope = validate_scope(scope) or 'workspace'
        require_session_id(resolved_scope, session_id)
        resolved_workspace_id = resolve_request_workspace_id(
          workspace_id,
          scope=resolved_scope,
          default_for_workspace_scope=resolved_scope == 'workspace',
        )
      except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

      documents = await run_store_call(state.store.list_documents)
      items: list[dict[str, Any]] = []
      for doc in documents:
        metadata = dict(doc.metadata or {})
        if not metadata.get('candidate'):
          continue
        if is_auto_admitted_candidate(metadata):
          continue
        review_status = str(metadata.get('review_status') or 'pending').lower()
        if requested != 'all' and review_status != requested:
          continue
        if not doc_matches_scope(
            doc,
            scope=resolved_scope,
            workspace_id=resolved_workspace_id,
            session_id=session_id,
          ):
            continue
        items.append({'id': doc.id, 'text': doc.text, 'metadata': metadata})
      return {'status': 'ok', 'candidates': items, 'count': len(items)}
