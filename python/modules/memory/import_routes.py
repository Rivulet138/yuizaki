"""Memory import route registration."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException

from .payloads import (
  MemoryDocPayload,
  MemoryImportPayload,
  MemorySoftForgetPayload,
  _normalize_optional_session_id,
  _normalize_optional_workspace_id,
  _payload_dict,
  _sanitize_create_metadata,
  _validate_layer,
  _validate_write_scope,
)


def register_memory_import_route(
  router: APIRouter,
  *,
  list_documents: Callable[..., Any],
  resolve_request_workspace_id: Callable[..., str | None],
  add_doc: Callable[..., Any],
  soft_forget_doc: Callable[..., Any],
) -> None:
    @router.post('/import')
    async def import_memory(payload: MemoryImportPayload) -> dict[str, Any]:
      """Restore safe records from a Yuizaki memory export.

      Imported lifecycle metadata is rebuilt by the normal create path. Terminal
      records are skipped so an export can never revive rejected, deleted, or
      superseded memory entries.
      """
      payload_dict = _payload_dict(payload)
      session_id = payload_dict.get('session_id')
      workspace_id = payload_dict.get('workspace_id')
      if payload.version != 1:
        raise HTTPException(status_code=400, detail='unsupported memory export version')
      try:
        _validate_write_scope(payload.scope, session_id)
      except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
      if payload.scope == 'session':
        source_workspaces: set[str] = set()
        for source_doc in payload.docs:
          metadata = source_doc.metadata or {}
          for source_workspace in (source_doc.workspace_id, metadata.get('workspace_id')):
            normalized_workspace = _normalize_optional_workspace_id(source_workspace)
            if normalized_workspace:
              source_workspaces.add(normalized_workspace)
          for source_session in (source_doc.session_id, metadata.get('session_id')):
            normalized_session = _normalize_optional_session_id(source_session)
            if normalized_session and normalized_session != session_id:
              raise HTTPException(status_code=403, detail={"error": "session_mismatch", "document_id": source_doc.id})
        if len(source_workspaces) > 1 or (workspace_id and source_workspaces - {workspace_id}):
          raise HTTPException(status_code=403, detail={"error": "workspace_mismatch", "message": "Imported session ownership conflicts with the target workspace"})
        if not workspace_id:
          # Each unassigned legacy record needs an explicit envelope binding;
          # ownership from a sibling record is not evidence for its workspace.
          if any(
            not _normalize_optional_workspace_id(doc.workspace_id)
            and not _normalize_optional_workspace_id((doc.metadata or {}).get('workspace_id'))
            for doc in payload.docs
          ):
            raise HTTPException(status_code=400, detail={"error": "workspace_assignment_required", "message": "Set workspace_id explicitly for unassigned session imports"})
          workspace_id = next(iter(source_workspaces), None)
      resolved_workspace_id = resolve_request_workspace_id(
        workspace_id,
        scope=payload.scope,
        default_for_workspace_scope=True,
      )
      target_workspace_id = resolved_workspace_id if payload.scope in {'workspace', 'session'} else None
      target_session_id = session_id if payload.scope == 'session' else None
      try:
        import_layers = [
          _validate_layer(doc.layer or (doc.metadata or {}).get('layer'))
          for doc in payload.docs
        ]
      except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
      existing_ids = {
        doc.id for doc in await list_documents()
      }
      imported: list[str] = []
      skipped: list[dict[str, Any]] = []
      restored_count = 0
      for source_doc, source_layer in zip(payload.docs, import_layers):
        source_metadata = dict(source_doc.metadata or {})
        source_status = str(source_metadata.get('review_status') or '').strip().lower()
        if source_metadata.get('candidate') or source_status in {'pending', 'rejected', 'deleted', 'superseded'}:
          skipped.append({'id': source_doc.id, 'reason': 'terminal_or_review_candidate'})
          continue
        if source_doc.id and source_doc.id in existing_ids:
          skipped.append({'id': source_doc.id, 'reason': 'id_exists'})
          continue
        imported_payload = MemoryDocPayload(
          id=source_doc.id,
          text=source_doc.text,
          metadata=_sanitize_create_metadata(source_metadata),
          scope=payload.scope,
          workspace_id=target_workspace_id,
          session_id=target_session_id,
          type=source_doc.type or source_metadata.get('type'),
          layer=source_layer,
          importance=source_doc.importance,
          confidence=source_doc.confidence,
          confidence_source=source_doc.confidence_source,
          source_kind=source_doc.source_kind,
          source_id=source_doc.source_id,
          turn_id=source_doc.turn_id,
          evidence=source_doc.evidence,
          dedupe=False,
        )
        try:
          result = await add_doc(imported_payload)
        except HTTPException as exc:
          skipped.append({'id': source_doc.id, 'reason': 'write_failed', 'detail': exc.detail})
          continue
        if result.get('status') != 'ok':
          skipped.append({'id': source_doc.id, 'reason': str(result.get('status') or 'write_skipped')})
          continue
        imported_id = str(result.get('id') or source_doc.id)
        imported.append(imported_id)
        existing_ids.add(imported_id)
        if source_metadata.get('soft_forgotten'):
          try:
            await soft_forget_doc(
              imported_id,
              MemorySoftForgetPayload(
                reason='memory_import_restore',
                session_id=target_session_id,
              ),
            )
            restored_count += 1
          except HTTPException as exc:
            skipped.append({'id': imported_id, 'reason': 'restore_state_failed', 'detail': exc.detail})
      reason_counts: dict[str, int] = {}
      for item in skipped:
        reason = str(item.get('reason') or 'unknown')
        reason_counts[reason] = reason_counts.get(reason, 0) + 1
      return {
        'status': 'ok',
        'imported_ids': imported,
        'imported_count': len(imported),
        'skipped': skipped,
        'skipped_count': len(skipped),
        'skipped_reason_counts': reason_counts,
        'restored_soft_forgotten_count': restored_count,
        'effects': {
          'authority_store': 'updated' if imported else 'unchanged',
          'index': 'rebuild_required' if imported else 'unchanged',
          'chat_references': 'preserved',
        },
        'scope': payload.scope,
        'workspace_id': target_workspace_id,
        'session_id': target_session_id,
      }
