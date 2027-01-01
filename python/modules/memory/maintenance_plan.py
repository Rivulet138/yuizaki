"""Pure planning for memory cleanup and retention operations."""
from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from .expiry import is_memory_expired
from .payloads import MemoryMaintenancePayload
from .route_policy import _coerce_unit, _normalized_memory_text, _timestamp_value
from .vector_store import Document


def build_memory_maintenance_plan(
  documents: list[Document],
  payload: MemoryMaintenancePayload,
  *,
  scope: str,
  workspace_id: str | None,
  doc_matches_scope: Callable[..., bool],
) -> dict[str, Any]:
  now = datetime.now(UTC)
  working_cutoff = now - timedelta(days=payload.working_retention_days)
  scoped_docs = [
    doc for doc in documents
    if doc_matches_scope(
      doc,
      scope=scope,
      workspace_id=workspace_id,
      session_id=payload.session_id,
    )
  ]
  candidates: dict[str, dict[str, Any]] = {}

  def _add_candidate(doc: Document, reason: str) -> None:
    metadata = doc.metadata or {}
    existing = candidates.get(doc.id)
    if existing is None:
      existing = {
        'id': doc.id,
        'text': doc.text,
        'action': 'delete',
        'reasons': [],
        'layer': str(metadata.get('layer') or 'semantic'),
        'importance': _coerce_unit(metadata.get('importance'), 0.5),
        'confidence': _coerce_unit(metadata.get('confidence'), 0.72),
        'quality_score': _coerce_unit(metadata.get('quality_score'), 0.72),
        'updated_at': metadata.get('updated_at') or metadata.get('timestamp'),
      }
      candidates[doc.id] = existing
    if reason not in existing['reasons']:
      existing['reasons'].append(reason)

  for doc in scoped_docs:
    if is_memory_expired(doc.metadata):
      _add_candidate(doc, 'expired')

  if payload.include_stale_working or payload.include_low_quality:
    for doc in scoped_docs:
      metadata = doc.metadata or {}
      layer_value = str(metadata.get('layer') or 'semantic')
      timestamp = _timestamp_value(metadata)
      importance = _coerce_unit(metadata.get('importance'), 0.5)
      quality = _coerce_unit(metadata.get('quality_score'), 0.72)
      protected = metadata.get('protected') is True or layer_value in {'profile', 'relationship'} or importance >= 0.8
      if payload.include_stale_working and layer_value in {'working', 'session'} and timestamp and timestamp <= working_cutoff:
        _add_candidate(doc, 'stale_working')
      if (
        payload.include_low_quality
        and not protected
        and quality <= payload.low_quality_threshold
        and timestamp
        and timestamp <= now - timedelta(days=1)
      ):
        _add_candidate(doc, 'low_quality')

  if payload.include_exact_duplicates:
    duplicate_groups: dict[tuple[str, str], list[Document]] = {}
    for doc in scoped_docs:
      normalized = _normalized_memory_text(doc.text)
      if normalized:
        layer_value = str((doc.metadata or {}).get('layer') or 'semantic')
        duplicate_groups.setdefault((layer_value, normalized), []).append(doc)
    for group in duplicate_groups.values():
      if len(group) < 2:
        continue
      ranked = sorted(
        group,
        key=lambda doc: (
          _coerce_unit((doc.metadata or {}).get('quality_score'), 0.72),
          _coerce_unit((doc.metadata or {}).get('importance'), 0.5),
          (_timestamp_value(doc.metadata or {}) or datetime(1970, 1, 1, tzinfo=UTC)).timestamp(),
        ),
        reverse=True,
      )
      for duplicate in ranked[1:]:
        _add_candidate(duplicate, 'exact_duplicate')

  ordered_candidates = sorted(
    candidates.values(),
    key=lambda item: str(item['id']),
  )
  policy_snapshot = {
    'scope': scope,
    'workspace_id': workspace_id,
    'session_id': payload.session_id,
    'working_retention_days': payload.working_retention_days,
    'low_quality_threshold': payload.low_quality_threshold,
    'include_stale_working': payload.include_stale_working,
    'include_low_quality': payload.include_low_quality,
    'include_exact_duplicates': payload.include_exact_duplicates,
  }
  document_snapshot = [
    {
      'id': doc.id,
      'text': doc.text,
      'metadata': doc.metadata or {},
    }
    for doc in sorted(scoped_docs, key=lambda item: item.id)
  ]
  preview_token = hashlib.sha256(
    json.dumps(
      {
        'policy': policy_snapshot,
        'documents': document_snapshot,
        'candidates': ordered_candidates,
      },
      ensure_ascii=False,
      sort_keys=True,
      default=str,
    ).encode('utf-8')
  ).hexdigest()
  return {
    'status': 'preview',
    'preview_token': preview_token,
    'policy': policy_snapshot,
    'summary': {
      'scanned_count': len(scoped_docs),
      'active_count': len(scoped_docs),
      'delete_count': len(ordered_candidates),
    },
    'candidates': ordered_candidates,
  }

