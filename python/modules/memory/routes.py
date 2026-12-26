# pyright: reportUnusedFunction=false

"""FastAPI routes for memory/RAG management.

Week 1 Task 1.3: Added typed memory write with importance filtering.
"""

from __future__ import annotations

import asyncio
import hashlib
import inspect
import json
import logging
import threading
from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from difflib import SequenceMatcher
from functools import wraps
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Response
from starlette.concurrency import run_in_threadpool

from .backend import MemoryBackend, MemorySearchIncompleteError
from .expiry import is_memory_expired, normalize_memory_expiry
from .metadata import (
  append_memory_version,
  candidate_tombstone_metadata,
  has_prior_version_snapshot,
  is_auto_admitted_candidate,
  memory_scope_rejection_reason,
  memory_state,
  normalize_memory_metadata,
  normalize_memory_validity,
  recall_rejection_reason,
)
from .operations import new_operation
from .route_state import MemoryState
from .payloads import (
  SERVER_OWNED_METADATA_FIELDS,
  VALID_MEMORY_LAYERS,
  VALID_MEMORY_SCOPES,
  MemoryAddPayload,
  MemoryCorrectionPayload,
  MemoryDocBatchDeletePayload,
  MemoryDocPayload,
  MemoryDocUpdatePayload,
  MemoryFeedbackPayload,
  MemoryImportPayload,
  MemoryMaintenanceApplyPayload,
  MemoryMaintenancePayload,
  MemoryRagQueryPayload,
  MemoryReviewPayload,
  MemoryRollbackPayload,
  MemorySoftForgetPayload,
  _mark_deprecated,
  _normalize_optional_session_id,
  _normalize_optional_workspace_id,
  _payload_dict,
  _require_session_id,
  _sanitize_create_metadata,
  _validate_layer,
  _validate_memory_role,
  _validate_scope,
  _validate_write_scope,
)
from .index_routes import register_memory_index_routes
from .import_routes import register_memory_import_route
from .maintenance_routes import register_memory_maintenance_routes
from .query_routes import register_memory_query_routes
from .delete_routes import register_memory_delete_routes
from .pipeline_routes import create_memory_pipeline_router
from .operation_routes import register_memory_operations_route
from .read_routes import register_memory_read_routes
from .review_routes import register_memory_review_routes
from .lifecycle_routes import register_memory_lifecycle_routes
from .create_routes import register_memory_create_routes
from .update_routes import register_memory_update_route
from .schema import MemorySearchFilters
from .vector_store import Document, MemoryType, is_memory_recallable

logger = logging.getLogger(__name__)

from .route_policy import (
  _append_audit,
  _apply_memory_role_governance,
  _apply_provenance,
  _candidate_payload,
  _coerce_importance,
  _coerce_unit,
  _find_merge_candidates,
  _memory_role_counts,
  _memory_type_value,
  _normalized_memory_text,
  _resolve_memory_layer,
  _resolve_memory_role,
  _resolve_memory_scope,
  _score_memory_quality,
  _timestamp_value,
  build_memory_metadata,
  route_memory_write,
)

def create_memory_router(
  state: MemoryState,
  get_active_workspace_id: Callable[[], str] | None = None,
  clear_memory_references: Callable[[list[str]], int] | None = None,
  count_memory_references: Callable[[list[str]], int] | None = None,
) -> APIRouter:
  router = APIRouter(prefix="/memory", tags=["memory"])

  def _persist_rebuild_job(job: MemoryIndexRebuildJob) -> None:
    persist = getattr(state.store, "persist_rebuild_job", None)
    if not callable(persist):
      return
    try:
      persist(job.snapshot())
    except Exception as exc:
      logger.warning("Failed to persist memory index rebuild job %s: %s", job.job_id, exc)

  if state.rebuild_job is None:
    load = getattr(state.store, "load_latest_rebuild_job", None)
    if callable(load):
      try:
        persisted = load()
        if isinstance(persisted, Mapping) and persisted.get("job_id"):
          restored_job = MemoryIndexRebuildJob.from_snapshot(persisted)
          if restored_job.state in {"queued", "running", "cancelling"}:
            restored_job.state = "interrupted"
            restored_job.phase = "interrupted"
            restored_job.finished_at = datetime.now(UTC).isoformat()
            restored_job.updated_at = restored_job.finished_at
            restored_job.last_error = "memory service restarted before index rebuild completed"
            restored_job.recoverable = True
            state.status = "error"
            mark_dirty = getattr(state.store, "mark_index_dirty", None)
            if callable(mark_dirty):
              mark_dirty()
            _persist_rebuild_job(restored_job)
          elif restored_job.state in {"failed", "interrupted"}:
            state.status = "error"
            mark_dirty = getattr(state.store, "mark_index_dirty", None)
            if callable(mark_dirty):
              mark_dirty()
          state.rebuild_job = restored_job
      except Exception as exc:
        logger.warning("Failed to restore memory index rebuild state: %s", exc)

  def _active_workspace_id() -> str | None:
    if get_active_workspace_id is None:
      return None
    return _normalize_optional_workspace_id(get_active_workspace_id()) or 'default'

  def _resolve_request_workspace_id(
    requested_workspace_id: Any,
    *,
    scope: str | None,
    default_for_workspace_scope: bool = False,
  ) -> str | None:
    requested = _normalize_optional_workspace_id(requested_workspace_id)
    active = _active_workspace_id()
    if active and requested and requested != active:
      raise HTTPException(
        status_code=403,
        detail={
          "error": "workspace_mismatch",
          "message": "Memory workspace does not match the active workspace",
          "active_workspace_id": active,
          "requested_workspace_id": requested,
        },
      )
    if active and not requested and scope in {'workspace', 'session'} and default_for_workspace_scope:
      return active
    return requested

  def _ensure_doc_in_active_workspace(doc: Document) -> None:
    active = _active_workspace_id()
    if not active:
      return
    metadata = doc.metadata or {}
    doc_workspace_id = _normalize_optional_workspace_id(metadata.get('workspace_id'))
    if metadata.get('scope') == 'session' and doc_workspace_id is None:
      raise HTTPException(
        status_code=403,
        detail={
          "error": "workspace_assignment_required",
          "message": "Legacy session memory requires explicit workspace assignment",
        },
      )
    if doc_workspace_id and doc_workspace_id != active:
      raise HTTPException(
        status_code=403,
        detail={
          "error": "workspace_mismatch",
          "message": "Memory document does not belong to the active workspace",
          "active_workspace_id": active,
          "document_workspace_id": doc_workspace_id,
        },
      )

  def _ensure_doc_scope_access(doc: Document, *, session_id: str | None = None) -> None:
    """Keep session-scoped mutations bound to the session that owns them."""
    _ensure_doc_in_active_workspace(doc)
    metadata = doc.metadata or {}
    if str(metadata.get('scope') or 'workspace') != 'session':
      return
    document_session_id = _normalize_optional_workspace_id(metadata.get('session_id'))
    requested_session_id = _normalize_optional_workspace_id(session_id)
    if document_session_id and requested_session_id == document_session_id:
      return
    raise HTTPException(
      status_code=403,
      detail={
        "error": "session_mismatch",
        "message": "Session-scoped memory requires its owning session",
        "document_session_id": document_session_id,
      },
    )

  async def _run_store_call(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    try:
      async with state.io_lock:
        return await run_in_threadpool(lambda: fn(*args, **kwargs))
    except MemorySearchIncompleteError as exc:
      raise HTTPException(status_code=503, detail=exc.to_detail()) from exc

  async def _run_dedupe_search(**kwargs: Any) -> list[dict[str, Any]]:
    """Fail closed when duplicate evidence is incomplete instead of writing blindly."""
    try:
      return await _run_store_call(_find_merge_candidates, state.store, **kwargs)
    except HTTPException as exc:
      if exc.status_code != 503 or not isinstance(exc.detail, dict):
        raise
      detail: dict[str, Any] = {
        **dict(exc.detail),
        "error": "memory_dedupe_incomplete",
        "operation": "dedupe",
        "complete": False,
        "backend": getattr(state.store, "backend_name", "unknown"),
        "cause": str(exc.detail.get("error") or MemorySearchIncompleteError.code),
      }
      raise HTTPException(status_code=503, detail=detail) from exc

  async def _record_operation(
    *,
    operation: str,
    document_id: str,
    document: Document | None = None,
    previous: Document | None = None,
    reason: str | None = None,
    evidence: Any = None,
    details: Mapping[str, Any] | None = None,
  ) -> None:
    metadata: Mapping[str, Any] = document.metadata if document is not None else {}
    previous_metadata: Mapping[str, Any] = previous.metadata if previous is not None else {}
    def _optional_revision(value: Any) -> int | None:
      if value is None or isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
      try:
        return int(value)
      except (TypeError, ValueError, OverflowError):
        return None

    before_revision = _optional_revision(previous_metadata.get('revision'))
    after_revision = _optional_revision(metadata.get('revision'))
    event = new_operation(
      operation=operation,
      document_id=document_id,
      scope=str(metadata.get('scope')) if metadata.get('scope') else None,
      workspace_id=str(metadata.get('workspace_id')) if metadata.get('workspace_id') else None,
      session_id=str(metadata.get('session_id')) if metadata.get('session_id') else None,
      reason=reason,
      evidence=evidence,
      before_revision=before_revision,
      after_revision=after_revision,
      details=dict(details or {}),
    )
    recorder = getattr(state.store, 'record_operation', None)
    try:
      if callable(recorder):
        await _run_store_call(recorder, event)
      else:
        state.operation_log.append(event)
    except Exception as exc:  # noqa: BLE001 - ledger is explanatory, not write authority
      logger.warning("Failed to record memory operation %s: %s", event.operation_id, exc)

  def _serialized_mutation(handler: Callable[..., Any]) -> Callable[..., Any]:
    @wraps(handler)
    async def wrapped(*args: Any, **kwargs: Any) -> Any:
      async with state.mutation_lock:
        return await handler(*args, **kwargs)

    return wrapped

  async def _delete_memory_documents(
    doc_ids: list[str],
    *,
    validate_document: Callable[[Document], None] | None = None,
  ) -> int:
    documents = await _run_store_call(state.store.list_documents)
    documents_by_id = {doc.id: doc for doc in documents}
    if validate_document is not None:
      for doc_id in doc_ids:
        existing = documents_by_id.get(doc_id)
        if existing is None:
          raise HTTPException(status_code=409, detail="memory maintenance target changed; preview again")
        validate_document(existing)
    for doc_id in doc_ids:
      existing = documents_by_id.get(doc_id)
      if existing is not None and bool((existing.metadata or {}).get('candidate')):
        # Replace authority atomically; never expose an absent replay identity.
        metadata = candidate_tombstone_metadata(existing.metadata)
        add_metadata = getattr(state.store, 'add_metadata_document', None)
        writer = add_metadata if callable(add_metadata) else state.store.add_document
        await _run_store_call(writer, Document(id=doc_id, text="", metadata=metadata))
      else:
        await _run_store_call(state.store.delete_document, doc_id)
      clear_payloads = getattr(state.store, 'clear_document_payloads', None)
      if callable(clear_payloads):
        await _run_store_call(clear_payloads, doc_id)
      state.operation_log.clear_document_payloads(doc_id)
      if existing is not None:
        await _record_operation(
          operation='delete',
          document_id=doc_id,
          document=existing,
          previous=existing,
          reason='permanent_delete',
        )
    clear_references = clear_memory_references
    if clear_references is None:
      return 0
    return int(await run_in_threadpool(lambda: clear_references(doc_ids)))

  def _normalize_expiry_for_write(metadata: dict[str, Any]) -> dict[str, Any]:
    try:
      return normalize_memory_validity(normalize_memory_expiry(metadata, reject_expired=True))
    except ValueError as exc:
      raise HTTPException(status_code=400, detail=str(exc)) from exc

  def _delete_effects(complete_status: str) -> dict[str, str]:
    # This optional capability only reads local state; never probe the index.
    read_cleanup = getattr(state.store, 'get_index_cleanup_status', None)
    cleanup = read_cleanup() if callable(read_cleanup) else 'unknown'
    if not isinstance(cleanup, str) or cleanup not in {'complete', 'pending', 'unknown'}:
      cleanup = 'unknown'
    return {
      'status': complete_status if cleanup == 'complete' else 'authority_deleted',
      'index_cleanup_status': cleanup,
    }

  def _write_effects(doc_id: str) -> dict[str, Any]:
    index_status = getattr(state.store, 'get_document_index_status', None)
    return {
      'storage_status': 'saved',
      'index_status': index_status(doc_id) if callable(index_status) else 'unknown',
    }

  def _serialize_document(doc: Document) -> dict[str, Any]:
    return {**doc.__dict__, **_write_effects(doc.id)}

  async def _write_memory_document(doc: Document) -> None:
    metadata = _normalize_expiry_for_write(dict(doc.metadata or {}))
    retired_fields = {'state', 'deleted_at', 'archived_at', 'superseded_at', 'maintenance_reasons'}
    rejected_fields = sorted(retired_fields.intersection(metadata))
    if rejected_fields:
      raise HTTPException(
        status_code=422,
        detail={
          "error": "retired_memory_fields",
          "fields": rejected_fields,
          "message": "Memory lifecycle fields are not supported",
        },
      )
    documents = await _run_store_call(state.store.list_documents)
    existing = next((item for item in documents if item.id == doc.id), None)
    if existing is not None:
      _ensure_doc_in_active_workspace(existing)
      if (existing.metadata or {}).get('candidate_deleted'):
        raise HTTPException(status_code=409, detail="permanently deleted memory cannot be modified")
    metadata = normalize_memory_metadata(metadata)
    if existing is not None:
      old_revision = int(normalize_memory_metadata(existing.metadata).get('revision', 1))
      if not has_prior_version_snapshot(metadata, revision=old_revision, text=existing.text):
        metadata = append_memory_version(
          doc_id=doc.id,
          old_text=existing.text,
          old_metadata=existing.metadata,
          new_metadata=metadata,
        )
    written = Document(id=doc.id, text=doc.text, metadata=metadata)
    await _run_store_call(state.store.add_document, written)
    latest_action = None
    audit = metadata.get('audit')
    if isinstance(audit, list) and audit and isinstance(audit[-1], Mapping):
      latest_action = str(audit[-1].get('action') or '').strip().lower()
    operation = {
      'create': 'create',
      'update': 'update',
      'correction': 'correction',
      'review': 'review',
      'review_approve': 'review',
      'review_reject': 'review',
      'soft_forget': 'forget',
      'restore': 'restore',
      'rollback': 'rollback',
      'delete_candidate': 'delete',
      'maintenance': 'maintenance',
    }.get(latest_action or '', 'update' if existing is not None else 'create')
    reason = None
    evidence = None
    if isinstance(audit, list) and audit and isinstance(audit[-1], Mapping):
      reason = str(audit[-1].get('reason') or '').strip() or None
      evidence = audit[-1].get('evidence')
    await _record_operation(
      operation=operation,
      document_id=doc.id,
      document=written,
      previous=existing,
      reason=reason,
      evidence=evidence,
    )

  async def _compact_storage() -> dict[str, Any] | None:
    compact_storage = getattr(state.store, 'compact_storage', None)
    if not callable(compact_storage):
      return None
    try:
      return await _run_store_call(compact_storage)
    except Exception as exc:
      return {
        'backend': getattr(state.store, 'backend_name', 'unknown'),
        'status': 'failed',
        'error': type(exc).__name__,
      }

  def _doc_matches_scope(
    doc: Document,
    *,
    scope: str,
    workspace_id: str | None,
    session_id: str | None,
    layer: str | None = None,
  ) -> bool:
    metadata = doc.metadata or {}
    if layer and str(metadata.get('layer') or 'semantic') != layer:
      return False
    return memory_scope_rejection_reason(
      metadata, scope=scope, workspace_id=workspace_id, session_id=session_id,
    ) is None

  register_memory_read_routes(
    router,
    state,
    _normalize_optional_session_id=_normalize_optional_session_id,
    _normalize_optional_workspace_id=_normalize_optional_workspace_id,
    _require_session_id=_require_session_id,
    _validate_scope=_validate_scope,
    _validate_layer=_validate_layer,
    _resolve_request_workspace_id=_resolve_request_workspace_id,
    _run_store_call=_run_store_call,
    _doc_matches_scope=_doc_matches_scope,
    _serialize_document=_serialize_document,
    _write_effects=_write_effects,
    register_operations=lambda: register_memory_operations_route(
      router,
      state,
      normalize_session_id=_normalize_optional_session_id,
      validate_scope=_validate_scope,
      require_session_id=_require_session_id,
      resolve_workspace_id=_resolve_request_workspace_id,
      run_store_call=_run_store_call,
    ),
  )

  register_memory_import_route(
    router,
    list_documents=lambda: _run_store_call(state.store.list_documents),
    resolve_request_workspace_id=_resolve_request_workspace_id,
    add_doc=lambda payload: add_doc(payload),
    soft_forget_doc=lambda doc_id, payload: soft_forget_doc(doc_id, payload),
  )

  register_memory_maintenance_routes(
    router,
    list_documents=lambda: _run_store_call(state.store.list_documents),
    resolve_request_workspace_id=_resolve_request_workspace_id,
    doc_matches_scope=_doc_matches_scope,
    ensure_doc_scope_access=_ensure_doc_scope_access,
    serialize_mutation=_serialized_mutation,
    delete_memory_documents=_delete_memory_documents,
    delete_effects=_delete_effects,
    compact_storage=_compact_storage,
  )

  def _prepare_new_memory(
    payload_dict: Mapping[str, Any],
    *,
    doc_id: str,
    text: str,
  ) -> tuple[Document, dict[str, Any]]:
    """Build the canonical document shared by create and compatibility writes."""
    source_metadata = _normalize_expiry_for_write(
      _sanitize_create_metadata(dict(payload_dict.get("metadata") or {}))
    )
    memory_type = _memory_type_value(
      payload_dict.get("type") or source_metadata.get("type") or MemoryType.FACT
    )
    importance = _coerce_importance(
      payload_dict.get("importance", source_metadata.get("importance", 0.5))
    )
    workspace_id = _resolve_request_workspace_id(
      payload_dict.get("workspace_id"),
      scope=_resolve_memory_scope(dict(payload_dict)),
      default_for_workspace_scope=True,
    )
    routing = route_memory_write(
      text=text,
      memory_type=memory_type,
      importance=importance,
      session_id=payload_dict.get("session_id"),
      workspace_id=workspace_id,
      metadata=source_metadata,
      explicit_layer=payload_dict.get("layer") if isinstance(payload_dict.get("layer"), str) else None,
      explicit_scope=payload_dict.get("scope") if isinstance(payload_dict.get("scope"), str) else None,
      memory_role=payload_dict.get("memory_role") if isinstance(payload_dict.get("memory_role"), str) else None,
    )
    metadata = _normalize_expiry_for_write(dict(routing["metadata"]))
    _apply_provenance(metadata, dict(payload_dict), preserve=False)
    metadata["confidence_history"].append({
      "at": metadata.get("timestamp"),
      "confidence": metadata.get("confidence"),
      "source": "create",
    })
    _append_audit(metadata, action="create")
    return Document(id=doc_id, text=text, metadata=metadata), {
      "type": memory_type,
      "memory_role": routing["memory_role"],
      "layer": routing["layer"],
      "scope": routing["scope"],
      "workspace_id": metadata.get("workspace_id"),
      "importance": importance,
    }

  register_memory_delete_routes(
    router,
    list_documents=lambda: _run_store_call(state.store.list_documents),
    normalize_session_id=_normalize_optional_session_id,
    ensure_doc_scope_access=_ensure_doc_scope_access,
    serialize_mutation=_serialized_mutation,
    delete_memory_documents=_delete_memory_documents,
    delete_effects=_delete_effects,
    compact_storage=_compact_storage,
    memory_role_counts=_memory_role_counts,
    resolve_memory_role=_resolve_memory_role,
    count_memory_references=count_memory_references,
  )

  add_doc = register_memory_create_routes(
    router,
    list_documents=lambda: _run_store_call(state.store.list_documents),
    ensure_doc_scope_access=_ensure_doc_scope_access,
    serialize_mutation=_serialized_mutation,
    validate_write_scope=_validate_write_scope,
    payload_to_dict=_payload_dict,
    prepare_new_memory=_prepare_new_memory,
    run_dedupe_search=_run_dedupe_search,
    coerce_unit=_coerce_unit,
    coerce_importance=_coerce_importance,
    write_memory_document=_write_memory_document,
    write_effects=_write_effects,
  )

  _update_doc_impl = register_memory_update_route(
    router,
    list_documents=lambda: _run_store_call(state.store.list_documents),
    ensure_doc_scope_access=_ensure_doc_scope_access,
    serialize_mutation=_serialized_mutation,
    payload_to_dict=_payload_dict,
    normalize_session_id=_normalize_optional_session_id,
    resolve_request_workspace_id=_resolve_request_workspace_id,
    score_memory_quality=_score_memory_quality,
    apply_memory_role_governance=_apply_memory_role_governance,
    apply_provenance=_apply_provenance,
    append_audit=_append_audit,
    write_memory_document=_write_memory_document,
    write_effects=_write_effects,
  )

  register_memory_review_routes(
    router,
    state,
    normalize_session_id=_normalize_optional_session_id,
    require_session_id=_require_session_id,
    validate_scope=_validate_scope,
    resolve_request_workspace_id=_resolve_request_workspace_id,
    run_store_call=_run_store_call,
    ensure_doc_scope_access=_ensure_doc_scope_access,
    record_operation=_record_operation,
    update_doc_impl=_update_doc_impl,
    write_memory_document=_write_memory_document,
    doc_matches_scope=_doc_matches_scope,
    append_audit=_append_audit,
    serialize_mutation=_serialized_mutation,
  )

  soft_forget_doc = register_memory_lifecycle_routes(
    router,
    list_documents=lambda: _run_store_call(state.store.list_documents),
    ensure_doc_scope_access=_ensure_doc_scope_access,
    write_memory_document=_write_memory_document,
    serialize_mutation=_serialized_mutation,
    append_audit=_append_audit,
  )

  register_memory_index_routes(router, state, _run_store_call, _persist_rebuild_job)
  register_memory_query_routes(router, state, resolve_request_workspace_id=_resolve_request_workspace_id)


  return router
