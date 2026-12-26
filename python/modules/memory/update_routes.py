"""Memory document update route and shared update handler."""
from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence
from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException

from .payloads import SERVER_OWNED_METADATA_FIELDS, MemoryDocUpdatePayload, _validate_write_scope
from .route_policy import (
  _coerce_importance,
  _memory_type_value,
  _resolve_memory_layer,
  _resolve_memory_role,
  _resolve_memory_scope,
  _score_memory_quality,
  _apply_memory_role_governance,
  _apply_provenance,
)
from .vector_store import Document, MemoryType


def register_memory_update_route(
  router: APIRouter,
  *,
  list_documents: Callable[[], Awaitable[Sequence[Document]]],
  ensure_doc_scope_access: Callable[..., None],
  serialize_mutation: Callable[[Callable[..., Any]], Callable[..., Any]],
  payload_to_dict: Callable[[Any], dict[str, Any]],
  normalize_session_id: Callable[[Any], str | None],
  resolve_request_workspace_id: Callable[..., str | None],
  score_memory_quality: Callable[..., dict[str, Any]],
  apply_memory_role_governance: Callable[[dict[str, Any], str], None],
  apply_provenance: Callable[..., None],
  append_audit: Callable[..., None],
  write_memory_document: Callable[[Document], Awaitable[None]],
  write_effects: Callable[[str], dict[str, Any]],
) -> Callable[..., Awaitable[dict[str, Any]]]:
  async def _update_doc_impl(
    doc_id: str,
    payload: MemoryDocUpdatePayload,
    *,
    audit_action: str,
  ) -> dict[str, Any]:
    payload_dict = payload_to_dict(payload)
    documents = await list_documents()
    existing = next((doc for doc in documents if doc.id == doc_id), None)
    if existing is None:
      raise HTTPException(status_code=404, detail="memory document not found")
    ensure_doc_scope_access(existing, session_id=payload.session_id)

    text = str(payload_dict.get("text") if payload_dict.get("text") is not None else existing.text).strip()
    if not text:
      raise HTTPException(status_code=400, detail="text is required")

    for key in ('session_id', 'workspace_id'):
      if key in payload.model_fields_set:
        payload_dict[key] = normalize_session_id(getattr(payload, key))
    existing_metadata = dict(existing.metadata or {})
    incoming_metadata = dict(payload_dict.get("metadata") or {})
    merged_metadata = {**existing_metadata, **incoming_metadata}
    # Origin, lifecycle, history, and audit state cannot be rewritten by a client update.
    immutable_fields = SERVER_OWNED_METADATA_FIELDS | {
      'source_kind', 'source_id', 'source_ids', 'turn_id', 'evidence',
    }
    for immutable_key in immutable_fields:
      if immutable_key in existing_metadata:
        merged_metadata[immutable_key] = existing_metadata[immutable_key]
      else:
        merged_metadata.pop(immutable_key, None)
    memory_type = _memory_type_value(payload_dict.get("type") or merged_metadata.get("type") or MemoryType.FACT)
    importance = _coerce_importance(payload_dict.get("importance", merged_metadata.get("importance", 0.5)))
    routing_payload = {
      **payload_dict,
      "type": memory_type,
      "importance": importance,
      "layer": payload_dict.get("layer") or merged_metadata.get("layer"),
      "scope": payload_dict.get("scope") or merged_metadata.get("scope"),
      "session_id": payload_dict.get("session_id", merged_metadata.get("session_id")),
      "workspace_id": payload_dict.get("workspace_id", merged_metadata.get("workspace_id")),
      "metadata": merged_metadata,
      "text": text,
    }
    layer = _resolve_memory_layer(routing_payload)
    memory_role = _resolve_memory_role(routing_payload)
    scope = _resolve_memory_scope(routing_payload)
    workspace_id = resolve_request_workspace_id(
      routing_payload.get("workspace_id"),
      scope=scope,
      default_for_workspace_scope=True,
    )
    try:
      _validate_write_scope(scope, routing_payload.get("session_id"))
    except ValueError as exc:
      raise HTTPException(status_code=400, detail=str(exc)) from exc
    now = datetime.now().isoformat()
    before = {
      "text": existing.text,
      "layer": existing_metadata.get("layer"),
      "scope": existing_metadata.get("scope"),
      "importance": existing_metadata.get("importance"),
    }
    metadata = {
      **merged_metadata,
      "layer": layer,
      "scope": scope,
      "type": memory_type,
      "memory_role": memory_role,
      "importance": importance,
      "timestamp": str(merged_metadata.get("timestamp") or now),
      "updated_at": now,
      "session_id": routing_payload.get("session_id"),
      "workspace_id": workspace_id,
    }
    metadata.update(score_memory_quality(routing_payload, metadata, importance=importance))
    apply_memory_role_governance(metadata, memory_role)
    apply_provenance(metadata, routing_payload, preserve=True)
    if payload_dict.get('confidence') is not None and payload_dict.get('confidence') != existing_metadata.get('confidence'):
      metadata['confidence_history'].append({'at': now, 'confidence': metadata.get('confidence'), 'source': 'update', 'reason': payload.edit_reason})
    if payload.turn_id or payload.evidence is not None:
      correction_history = metadata.get('correction_history')
      corrections = list(correction_history) if isinstance(correction_history, list) else []
      correction: dict[str, Any] = {
        'at': now,
        'reason': payload.edit_reason or 'memory_update',
      }
      if payload.turn_id:
        correction['turn_id'] = payload.turn_id
      if payload.evidence is not None:
        correction['evidence'] = payload.evidence
      corrections.append(correction)
      metadata['correction_history'] = corrections[-25:]
    append_audit(metadata, action=audit_action, reason=payload.edit_reason, before=before)

    await write_memory_document(Document(id=doc_id, text=text, metadata=metadata))
    return {"status": "updated", "id": doc_id, "layer": layer, "scope": scope, "importance": importance, **write_effects(doc_id)}

  @router.put("/docs/{doc_id:path}")
  @serialize_mutation
  async def update_doc(doc_id: str, payload: MemoryDocUpdatePayload) -> dict[str, Any]:
    return await _update_doc_impl(doc_id, payload, audit_action='update')

  return _update_doc_impl

