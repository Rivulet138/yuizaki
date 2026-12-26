"""Read-only memory document, export, and overview routes."""
from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from .metadata import is_auto_admitted_candidate, memory_state, recall_rejection_reason
from .route_state import MemoryState
from .vector_store import Document


def register_memory_read_routes(
  router: APIRouter,
  state: MemoryState,
  *,
  _normalize_optional_session_id: Callable[..., Any],
  _normalize_optional_workspace_id: Callable[..., Any],
  _require_session_id: Callable[..., Any],
  _validate_scope: Callable[..., Any],
  _validate_layer: Callable[..., Any],
  _resolve_request_workspace_id: Callable[..., Any],
  _run_store_call: Callable[..., Any],
  _doc_matches_scope: Callable[..., Any],
  _serialize_document: Callable[..., Any],
  _write_effects: Callable[..., Any],
  register_operations: Callable[[], None],
) -> None:
  @router.get("/docs")
  async def list_docs(
    scope: str | None = None,
    workspace_id: str | None = None,
    session_id: str | None = None,
    layer: str | None = None,
    include_state: str = 'active',
  ) -> dict[str, Any]:
    session_id = _normalize_optional_session_id(session_id)
    try:
      resolved_scope = _validate_scope(scope) or 'workspace'
      _require_session_id(resolved_scope, session_id)
      resolved_layer = _validate_layer(layer) if layer else None
      if include_state not in {'active', 'forgotten', 'all'}:
        raise ValueError('include_state must be active, forgotten, or all')
      resolved_workspace_id = _resolve_request_workspace_id(
        workspace_id,
        scope=resolved_scope,
        default_for_workspace_scope=True,
      )
    except ValueError as exc:
      raise HTTPException(status_code=400, detail=str(exc)) from exc

    documents = await _run_store_call(state.store.list_documents)
    return {
      "docs": [
        _serialize_document(doc) for doc in documents
        if _doc_matches_scope(
          doc,
          scope=resolved_scope,
          workspace_id=resolved_workspace_id,
          session_id=session_id,
          layer=resolved_layer,
        )
        and (
          include_state == 'all'
          or (include_state == 'forgotten' and memory_state(doc.metadata) == 'forgotten')
          or (include_state == 'active' and memory_state(doc.metadata) == 'active')
        )
      ]
    }

  register_operations()

  @router.get("/export")
  async def export_memory(
    scope: str | None = None,
    workspace_id: str | None = None,
    session_id: str | None = None,
    include_state: str = 'active',
  ) -> JSONResponse:
    """Export memory records for an explicit local backup scope.

    The export is intentionally metadata-first and excludes vector/index data;
    the index can be rebuilt from the exported records after restore.
    """
    session_id = _normalize_optional_session_id(session_id)
    try:
      resolved_scope = _validate_scope(scope) or 'workspace'
      _require_session_id(resolved_scope, session_id)
      if include_state not in {'active', 'forgotten', 'all'}:
        raise ValueError('include_state must be active, forgotten, or all')
      resolved_workspace_id = _resolve_request_workspace_id(
        workspace_id,
        scope=resolved_scope,
        default_for_workspace_scope=True,
      )
    except ValueError as exc:
      raise HTTPException(status_code=400, detail=str(exc)) from exc

    documents = await _run_store_call(state.store.list_documents)
    exported_docs = [
      {
        'id': doc.id,
        'text': doc.text,
        'metadata': dict(doc.metadata or {}),
        'layer': str((doc.metadata or {}).get('layer') or 'semantic'),
      }
      for doc in documents
      if _doc_matches_scope(
        doc,
        scope=resolved_scope,
        workspace_id=resolved_workspace_id,
        session_id=session_id,
      )
      and (
        include_state == 'all'
        or (include_state == 'forgotten' and memory_state(doc.metadata) == 'forgotten')
        or (include_state == 'active' and memory_state(doc.metadata) == 'active')
      )
    ]
    payload = {
      'format': 'yuizaki-memory-export',
      'version': 1,
      'exported_at': datetime.now(UTC).isoformat(),
      'scope': resolved_scope,
      'workspace_id': resolved_workspace_id,
      'session_id': session_id,
      'include_state': include_state,
      'count': len(exported_docs),
      'docs': exported_docs,
    }
    return JSONResponse(
      content=payload,
      headers={'Content-Disposition': 'attachment; filename="yuizaki-memory-export.json"'},
    )

  @router.get('/overview')
  async def memory_overview(
    scope: str | None = None,
    workspace_id: str | None = None,
    session_id: str | None = None,
  ) -> dict[str, Any]:
    session_id = _normalize_optional_session_id(session_id)
    try:
      resolved_scope = _validate_scope(scope) or 'workspace'
      _require_session_id(resolved_scope, session_id)
      resolved_workspace_id = _resolve_request_workspace_id(
        workspace_id,
        scope=resolved_scope,
        default_for_workspace_scope=True,
      )
    except ValueError as exc:
      raise HTTPException(status_code=400, detail=str(exc)) from exc
    documents = await _run_store_call(state.store.list_documents)
    scoped = [
      doc for doc in documents
      if _doc_matches_scope(
        doc,
        scope=resolved_scope,
        workspace_id=resolved_workspace_id,
        session_id=session_id,
      )
    ]
    backend_status = await _run_store_call(state.store.get_status)

    def _counts(key_fn: Callable[[Document], str]) -> dict[str, int]:
      counts: dict[str, int] = {}
      for document in scoped:
        key = key_fn(document)
        counts[key] = counts.get(key, 0) + 1
      return counts

    latest = sorted(
      (
        {
          'id': doc.id,
          'text': doc.text,
          'updated_at': (doc.metadata or {}).get('updated_at') or (doc.metadata or {}).get('timestamp'),
          'state': memory_state(doc.metadata),
          'layer': (doc.metadata or {}).get('layer') or 'semantic',
          'source': (doc.metadata or {}).get('source_kind') or (doc.metadata or {}).get('source') or 'unknown',
          'scope': (doc.metadata or {}).get('scope') or 'workspace',
          'memory_role': (doc.metadata or {}).get('memory_role'),
          'review_status': (doc.metadata or {}).get('review_status'),
          'relationship_event': (doc.metadata or {}).get('relationship_event'),
          'action': (
            ((doc.metadata or {}).get('audit') or [{}])[-1].get('action')
            if isinstance((doc.metadata or {}).get('audit'), list)
            and ((doc.metadata or {}).get('audit') or [])
            and isinstance(((doc.metadata or {}).get('audit') or [{}])[-1], dict)
            else None
          ),
        }
        for doc in scoped
      ),
      key=lambda item: str(item.get('updated_at') or ''),
      reverse=True,
    )[:10]
    review_counts = _counts(lambda doc: 'approved' if is_auto_admitted_candidate(doc.metadata) else str((doc.metadata or {}).get('review_status') or 'unreviewed'))
    recallable_count = sum(1 for doc in scoped if recall_rejection_reason(doc.metadata) is None)
    return {
      'total': len(scoped),
      'recallable': recallable_count,
      'by_index_status': _counts(lambda doc: str(_write_effects(doc.id)['index_status'])),
      'recall_policy': {'scope': resolved_scope, 'inherited_scopes': []},
      'integrity': {
        'orphan_session_ids': [
          doc.id for doc in documents
          if str((doc.metadata or {}).get('scope')) == 'session'
          and not _normalize_optional_session_id((doc.metadata or {}).get('session_id'))
          and (not resolved_workspace_id or _normalize_optional_workspace_id((doc.metadata or {}).get('workspace_id')) in (None, resolved_workspace_id))
        ][:100],
        'orphan_resolution': 'explicit_assignment_required',
      },
      'deletion_scope': {
        'authority': 'body_and_sensitive_metadata_removed',
        'derived_indexes': 'removed_or_marked_for_recovery',
        'chat_history': 'unchanged', 'summaries': 'unchanged', 'backups': 'unchanged',
      },
      'by_state': _counts(lambda doc: memory_state(doc.metadata)),
      'by_layer': _counts(lambda doc: str((doc.metadata or {}).get('layer') or 'semantic')),
      'by_source': _counts(
        lambda doc: str((doc.metadata or {}).get('source_kind') or (doc.metadata or {}).get('source') or 'unknown')
      ),
      'by_review_status': review_counts,
      'index_health': {
        'backend': backend_status.backend,
        'healthy': backend_status.healthy,
        'message': backend_status.message,
        'status': state.status,
        'metadata': backend_status.metadata or {},
      },
      'latest_activity': latest,
    }
