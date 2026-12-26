"""Memory maintenance route registration."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException

from .maintenance_plan import build_memory_maintenance_plan
from .payloads import (
  MemoryMaintenanceApplyPayload,
  MemoryMaintenancePayload,
  _normalize_optional_session_id,
  _require_session_id,
)
from .vector_store import Document


def register_memory_maintenance_routes(
  router: APIRouter,
  *,
  list_documents: Callable[..., Any],
  resolve_request_workspace_id: Callable[..., str | None],
  doc_matches_scope: Callable[..., bool],
  ensure_doc_scope_access: Callable[..., None],
  serialize_mutation: Any,
  delete_memory_documents: Callable[..., Any],
  delete_effects: Callable[..., dict[str, Any]],
  compact_storage: Callable[..., Any],
) -> None:
    @router.post('/maintenance/preview')
    async def preview_memory_maintenance(payload: MemoryMaintenancePayload) -> dict[str, Any]:
      resolved_scope = payload.scope or 'workspace'
      session_id = _normalize_optional_session_id(payload.session_id)
      try:
        _require_session_id(resolved_scope, session_id)
      except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
      resolved_workspace_id = resolve_request_workspace_id(
        payload.workspace_id,
        scope=resolved_scope,
        default_for_workspace_scope=True,
      )
      documents = await list_documents()
      return build_memory_maintenance_plan(
        documents,
        payload.model_copy(update={'session_id': session_id}),
        scope=resolved_scope,
        workspace_id=resolved_workspace_id,
        doc_matches_scope=doc_matches_scope,
      )

    @router.post('/maintenance/apply')
    @serialize_mutation
    async def apply_memory_maintenance(payload: MemoryMaintenanceApplyPayload) -> dict[str, Any]:
      if payload.confirmation != 'PERMANENT_DELETE':
        raise HTTPException(
          status_code=400,
          detail={
            'error': 'memory_purge_confirmation_required',
            'message': 'confirmation must be PERMANENT_DELETE',
          },
        )
      resolved_scope = payload.scope or 'workspace'
      session_id = _normalize_optional_session_id(payload.session_id)
      try:
        _require_session_id(resolved_scope, session_id)
      except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
      resolved_workspace_id = resolve_request_workspace_id(
        payload.workspace_id,
        scope=resolved_scope,
        default_for_workspace_scope=True,
      )
      documents = await list_documents()
      plan = build_memory_maintenance_plan(
        documents,
        payload.model_copy(update={'session_id': session_id}),
        scope=resolved_scope,
        workspace_id=resolved_workspace_id,
        doc_matches_scope=doc_matches_scope,
      )
      if payload.preview_token != plan['preview_token']:
        raise HTTPException(
          status_code=409,
          detail={
            'error': 'memory_maintenance_preview_stale',
            'message': 'Memory changed after preview; preview again before applying maintenance',
          },
        )
      purge_ids = [str(item['id']) for item in plan['candidates']]
      def _validate_purge_document(doc: Document) -> None:
        ensure_doc_scope_access(doc, session_id=session_id)
        if not doc_matches_scope(doc, scope=resolved_scope, workspace_id=resolved_workspace_id, session_id=session_id):
          raise HTTPException(status_code=403, detail={"error": "memory_maintenance_scope_mismatch", "document_id": doc.id})

      cleared_references = await delete_memory_documents(purge_ids, validate_document=_validate_purge_document)
      return {
        **delete_effects('purged'),
        'changed_ids': purge_ids,
        'changed_count': len(purge_ids),
        'cleared_message_references': cleared_references,
        'storage': await compact_storage(),
      }
