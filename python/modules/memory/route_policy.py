"""Memory write routing and quality policy helpers."""
from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from difflib import SequenceMatcher
from typing import Any

from .backend import MemoryBackend
from .payloads import (
  VALID_MEMORY_LAYERS,
  VALID_MEMORY_SCOPES,
  _normalize_optional_session_id,
  _normalize_optional_workspace_id,
  _validate_memory_role,
)
from .schema import MemorySearchFilters
from .vector_store import Document, MemoryType, is_memory_recallable


def build_memory_metadata(payload: dict[str, Any], *, layer: str, scope: str, memory_type: str, importance: float) -> dict[str, Any]:
  now = datetime.now().isoformat()
  session_id = _normalize_optional_session_id(payload.get('session_id'))
  workspace_id = _normalize_optional_workspace_id(payload.get('workspace_id'))
  metadata = {
    **(payload.get('metadata') or {}),
    'layer': layer,
    'scope': scope,
    'type': memory_type,
    'importance': importance,
    'timestamp': now,
    'session_id': session_id,
    'workspace_id': workspace_id,
  }
  metadata['memory_role'] = _resolve_memory_role({**payload, 'layer': layer, 'type': memory_type})
  metadata.update(_score_memory_quality(payload, metadata, importance=importance))
  return metadata


def _coerce_importance(value: Any, default: float = 0.5) -> float:
  try:
    return float(value)
  except (TypeError, ValueError):
    return default


def _memory_type_value(value: Any) -> str:
  if isinstance(value, MemoryType):
    return value.value
  raw = str(value or MemoryType.FACT.value).strip()
  if raw.startswith('MemoryType.'):
    return raw.split('.', 1)[1].lower()
  return raw or MemoryType.FACT.value


def _resolve_memory_role(payload: dict[str, Any]) -> str:
  explicit = payload.get('memory_role')
  if explicit is None and isinstance(payload.get('metadata'), dict):
    explicit = payload['metadata'].get('memory_role')
  validated = _validate_memory_role(str(explicit).strip() if explicit is not None else None)
  if validated:
    return validated
  metadata = payload.get('metadata') or {}
  source = str(metadata.get('source') or '').strip().lower() if isinstance(metadata, dict) else ''
  layer = str(payload.get('layer') or '').strip().lower()
  memory_type = _memory_type_value(payload.get('type', MemoryType.FACT))
  if source == 'relationship' or layer == 'relationship':
    return 'relationship_event'
  if source in {'reflection', 'failure', 'failure_reflection'} or layer == 'reflective':
    return 'failure_reflection'
  if source in {'tool', 'permission', 'tool_permission'}:
    return 'tool_permission'
  if source in {'skill', 'reusable_skill'}:
    return 'reusable_skill'
  if memory_type == MemoryType.EVENT or layer in {'episodic', 'working'}:
    return 'task_experience'
  return 'user_fact'


def _apply_memory_role_governance(metadata: dict[str, Any], role: str) -> dict[str, Any]:
  """Keep operational permission history review-only and out of normal recall."""
  metadata['memory_role'] = role
  if role == 'tool_permission':
    metadata.update({
      'sensitivity': 'high',
      'sensitive_category': 'tool_permission',
      'review_required': True,
      'candidate': True,
      'review_status': 'pending',
    })
  return metadata


def _coerce_unit(value: Any, default: float) -> float:
  try:
    number = float(value)
  except (TypeError, ValueError):
    number = default
  return min(1.0, max(0.0, number))


def _score_memory_quality(payload: dict[str, Any], metadata: dict[str, Any], *, importance: float) -> dict[str, Any]:
  explicit_confidence = payload.get('confidence', metadata.get('confidence'))
  source = str(metadata.get('source') or payload.get('source') or 'manual').strip() or 'manual'
  if explicit_confidence is not None:
    confidence = _coerce_unit(explicit_confidence, 0.7)
    confidence_source = str(payload.get('confidence_source') or metadata.get('confidence_source') or 'explicit')
  elif source in {'manual', 'profile', 'relationship', 'reflection'}:
    confidence = 0.86
    confidence_source = 'source'
  elif payload.get('session_id'):
    confidence = 0.68
    confidence_source = 'session'
  else:
    confidence = 0.72
    confidence_source = 'default'

  text = str(payload.get('text') or '')
  completeness = min(1.0, max(0.35, len(text.strip()) / 80.0))
  quality_score = round((_coerce_unit(importance, 0.5) * 0.35) + (confidence * 0.45) + (completeness * 0.2), 3)
  return {
    'confidence': round(confidence, 3),
    'confidence_source': confidence_source,
    'quality_score': quality_score,
  }


def _append_audit(metadata: dict[str, Any], *, action: str, reason: str | None = None, before: dict[str, Any] | None = None) -> dict[str, Any]:
  history = metadata.get('audit')
  audit = list(history) if isinstance(history, list) else []
  event: dict[str, Any] = {
    'at': datetime.now().isoformat(),
    'action': action,
    'actor': 'memory-api',
  }
  if metadata.get('memory_role'):
    event['memory_role'] = metadata['memory_role']
  if reason:
    event['reason'] = reason
  if before:
    event['before'] = before
  audit.append(event)
  audit_limit = 100
  truncated_count = max(0, int(metadata.get('audit_truncated', 0) or 0))
  if len(audit) > audit_limit:
    truncated_count += len(audit) - audit_limit
    audit = audit[-audit_limit:]
  metadata['audit'] = audit
  if truncated_count:
    metadata['audit_truncated'] = truncated_count
  else:
    metadata.pop('audit_truncated', None)
  return metadata


def _apply_provenance(metadata: dict[str, Any], payload: dict[str, Any], *, preserve: bool = True) -> dict[str, Any]:
  """Normalize provenance fields while keeping the original origin immutable."""
  keys = ('source_kind', 'source_id', 'turn_id', 'evidence')
  for key in keys:
    value = payload.get(key)
    if value is None and isinstance(payload.get('metadata'), dict):
      value = payload['metadata'].get(key)
    if value is not None and (not preserve or key not in metadata):
      metadata[key] = value
  history = metadata.get('confidence_history')
  if not isinstance(history, list):
    history = []
  supplied = payload.get('confidence_history')
  if isinstance(supplied, list) and not history:
    history = [item for item in supplied if isinstance(item, dict)]
  metadata['confidence_history'] = history[-50:]
  return metadata


def _timestamp_value(metadata: dict[str, Any]) -> datetime | None:
  raw = metadata.get('updated_at') or metadata.get('timestamp')
  if not isinstance(raw, str) or not raw.strip():
    return None
  normalized = raw.strip().replace('Z', '+00:00')
  try:
    parsed = datetime.fromisoformat(normalized)
  except ValueError:
    return None
  if parsed.tzinfo is None:
    return parsed.replace(tzinfo=UTC)
  return parsed.astimezone(UTC)


def _normalized_memory_text(text: str) -> str:
  return ' '.join(str(text or '').lower().split())


def _candidate_payload(doc: Document, score: float) -> dict[str, Any]:
  metadata = doc.metadata or {}
  return {
    'id': doc.id,
    'text': doc.text,
    'score': round(float(score), 4),
    'layer': metadata.get('layer'),
    'scope': metadata.get('scope'),
    'type': metadata.get('type'),
    'memory_role': metadata.get('memory_role'),
    'importance': metadata.get('importance'),
    'confidence': metadata.get('confidence'),
    'quality_score': metadata.get('quality_score'),
  }


def _memory_role_counts(documents: list[Document]) -> dict[str, int]:
  counts: dict[str, int] = {}
  for document in documents:
    metadata = document.metadata or {}
    role = _resolve_memory_role(metadata)
    counts[role] = counts.get(role, 0) + 1
  return dict(sorted(counts.items()))


def _find_merge_candidates(
  store: MemoryBackend,
  *,
  text: str,
  layer: str,
  scope: str,
  workspace_id: str | None,
  session_id: str | None,
  memory_role: str | None = None,
  threshold: float,
  exclude_id: str | None = None,
) -> list[dict[str, Any]]:
  query = text.strip()
  if not query:
    return []
  filters = MemorySearchFilters(
    scope=scope,
    workspace_id=workspace_id,
    session_id=session_id,
    layers=[layer],
    memory_role=memory_role,
  )
  results = store.search_with_rerank(query=query, top_k=5, filters=filters, quality_weight=0.0, recency_weight=0.0)
  normalized = ' '.join(query.lower().split())
  candidates: list[dict[str, Any]] = []
  for doc, score in results:
    if exclude_id and doc.id == exclude_id:
      continue
    doc_normalized = ' '.join((doc.text or '').lower().split())
    text_similarity = SequenceMatcher(None, normalized, doc_normalized).ratio() if normalized and doc_normalized else 0.0
    exact = bool(normalized and normalized == doc_normalized)
    if exact or (float(score) >= threshold and text_similarity >= threshold):
      candidate = _candidate_payload(doc, score)
      candidate['text_similarity'] = round(float(text_similarity), 4)
      candidate['match_reason'] = 'exact_text' if exact else 'semantic_and_text'
      candidates.append(candidate)
  return candidates


def _resolve_memory_layer(payload: dict[str, Any]) -> str:
  explicit = payload.get('layer')
  if isinstance(explicit, str) and explicit.strip() in VALID_MEMORY_LAYERS:
    return explicit.strip()

  memory_type = _memory_type_value(payload.get('type', MemoryType.FACT))
  metadata = payload.get('metadata') or {}
  importance = float(payload.get('importance', 0.5))

  if isinstance(metadata, dict) and metadata.get('source') == 'profile':
    return 'profile'
  if isinstance(metadata, dict) and metadata.get('source') == 'relationship':
    return 'relationship'
  if isinstance(metadata, dict) and metadata.get('source') == 'reflection':
    return 'reflective'
  if memory_type == MemoryType.PREFERENCE:
    return 'profile'
  if memory_type == MemoryType.EVENT:
    return 'episodic'
  if payload.get('session_id'):
    return 'working'
  if importance >= 0.8:
    return 'semantic'
  return 'semantic'


def route_memory_write(
  *,
  text: str,
  memory_type: str,
  importance: float,
  session_id: str | None,
  workspace_id: str | None,
  metadata: dict[str, Any] | None = None,
  explicit_layer: str | None = None,
  explicit_scope: str | None = None,
  memory_role: str | None = None,
) -> dict[str, Any]:
  session_id = _normalize_optional_session_id(session_id)
  workspace_id = _normalize_optional_workspace_id(workspace_id)
  payload: dict[str, Any] = {
    'text': text,
    'type': memory_type,
    'importance': importance,
    'session_id': session_id,
    'workspace_id': workspace_id,
    'metadata': metadata or {},
    'memory_role': memory_role,
  }
  if explicit_layer:
    payload['layer'] = explicit_layer
  if explicit_scope:
    payload['scope'] = explicit_scope
  layer = _resolve_memory_layer(payload)
  scope = _resolve_memory_scope(payload)
  memory_role = _resolve_memory_role(payload)
  metadata = build_memory_metadata(payload, layer=layer, scope=scope, memory_type=memory_type, importance=importance)
  _apply_memory_role_governance(metadata, memory_role)
  return {
    'layer': layer,
    'scope': scope,
    'memory_role': memory_role,
    'metadata': metadata,
  }


def _resolve_memory_scope(payload: dict[str, Any]) -> str:
  explicit = payload.get('scope')
  if isinstance(explicit, str) and explicit.strip() in VALID_MEMORY_SCOPES:
    return explicit.strip()

  if payload.get('session_id'):
    return 'session'
  if payload.get('workspace_id'):
    return 'workspace'
  return 'global'
