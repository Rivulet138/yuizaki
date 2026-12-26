"""Request payloads and validation rules for memory routes."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from fastapi import Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

VALID_MEMORY_LAYERS = {'profile', 'working', 'episodic', 'relationship', 'reflective', 'semantic', 'session'}
VALID_MEMORY_SCOPES = {'global', 'workspace', 'session'}
VALID_MEMORY_ROLES = {
  'user_fact', 'relationship_event', 'task_experience',
  'failure_reflection', 'reusable_skill', 'tool_permission',
}


def _mark_deprecated(response: Response) -> None:
  response.headers["Deprecation"] = "true"
  response.headers["Link"] = '</memory/query>; rel="successor-version"'


SERVER_OWNED_METADATA_FIELDS = frozenset({
  'schema_version',
  'revision',
  'created_at',
  'ingested_at',
  'version_history',
  'version_history_truncated',
  'audit',
  'audit_truncated',
  'confidence_history',
  'correction_history',
  'soft_forgotten',
  'soft_forgotten_at',
  'soft_forget_turn_id',
  'candidate_deleted',
  'candidate_deleted_at',
  'superseded_by',
  'candidate',
  'candidate_id',
  'review_status',
  'review_required',
  'sensitive_category',
  'sensitivity',
  'source_kind',
  'source_id',
  'turn_id',
  'evidence',
})


def _sanitize_create_metadata(metadata: Mapping[str, Any] | None) -> dict[str, Any]:
  return {
    key: value
    for key, value in (metadata or {}).items()
    if key not in SERVER_OWNED_METADATA_FIELDS
  }


class MemoryDocPayload(BaseModel):
  model_config = ConfigDict(extra='forbid')

  id: str | None = None
  text: str = ''
  metadata: dict[str, Any] = Field(default_factory=dict)
  scope: str | None = None
  workspace_id: str | None = None
  session_id: str | None = None
  layer: str | None = None
  type: str | None = None
  memory_role: str | None = None
  importance: float | None = None
  confidence: float | None = None
  confidence_source: str | None = None
  source_kind: str | None = None
  source_id: str | None = None
  turn_id: str | None = None
  evidence: Any = None
  confidence_history: list[dict[str, Any]] | None = None
  dedupe: bool = True
  dedupe_threshold: float = Field(default=0.92, ge=0, le=1)

  @field_validator('scope')
  @classmethod
  def validate_scope(cls, value: str | None) -> str | None:
    return _validate_scope(value)

  @field_validator('layer')
  @classmethod
  def validate_layer(cls, value: str | None) -> str | None:
    return _validate_layer(value)

  @field_validator('memory_role')
  @classmethod
  def validate_memory_role(cls, value: str | None) -> str | None:
    return _validate_memory_role(value)

  @field_validator('importance', 'confidence')
  @classmethod
  def validate_unit(cls, value: float | None) -> float | None:
    return _validate_unit_field(value)


class MemoryDocUpdatePayload(BaseModel):
  model_config = ConfigDict(extra='forbid')

  text: str | None = None
  metadata: dict[str, Any] = Field(default_factory=dict)
  scope: str | None = None
  workspace_id: str | None = None
  session_id: str | None = None
  layer: str | None = None
  type: str | None = None
  memory_role: str | None = None
  importance: float | None = None
  confidence: float | None = None
  confidence_source: str | None = None
  edit_reason: str | None = None
  turn_id: str | None = None
  evidence: Any = None

  @field_validator('scope')
  @classmethod
  def validate_scope(cls, value: str | None) -> str | None:
    return _validate_scope(value)

  @field_validator('layer')
  @classmethod
  def validate_layer(cls, value: str | None) -> str | None:
    return _validate_layer(value)

  @field_validator('memory_role')
  @classmethod
  def validate_memory_role(cls, value: str | None) -> str | None:
    return _validate_memory_role(value)

  @field_validator('importance', 'confidence')
  @classmethod
  def validate_unit(cls, value: float | None) -> float | None:
    return _validate_unit_field(value)


class MemoryDocBatchDeletePayload(BaseModel):
  model_config = ConfigDict(extra='forbid')

  ids: list[str] = Field(min_length=1, max_length=5000)

  @field_validator('ids')
  @classmethod
  def validate_ids(cls, value: list[str]) -> list[str]:
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in value:
      doc_id = str(item or '').strip()
      if not doc_id:
        raise ValueError('ids must not contain empty values')
      if doc_id not in seen:
        cleaned.append(doc_id)
        seen.add(doc_id)
    return cleaned


class MemoryCorrectionPayload(BaseModel):
  model_config = ConfigDict(extra='forbid')
  text: str = Field(min_length=1)
  reason: str | None = None
  turn_id: str | None = None
  session_id: str | None = None
  evidence: Any = None
  confidence: float | None = None

  @field_validator('confidence')
  @classmethod
  def validate_confidence(cls, value: float | None) -> float | None:
    return _validate_unit_field(value)


class MemorySoftForgetPayload(BaseModel):
  model_config = ConfigDict(extra='forbid')
  reason: str | None = None
  turn_id: str | None = None
  session_id: str | None = None


class MemoryFeedbackPayload(BaseModel):
  model_config = ConfigDict(extra='forbid')
  feedback: str
  session_id: str | None = None

  @field_validator('feedback')
  @classmethod
  def validate_feedback(cls, value: str) -> str:
    normalized = str(value or '').strip().lower()
    if normalized not in {'helpful', 'not_helpful', 'incorrect', 'dismissed'}:
      raise ValueError('feedback must be helpful, not_helpful, incorrect, or dismissed')
    return normalized


class MemoryReviewPayload(BaseModel):
  model_config = ConfigDict(extra='forbid')
  decision: str
  reason: str | None = None
  session_id: str | None = None

  @field_validator('decision')
  @classmethod
  def validate_decision(cls, value: str) -> str:
    normalized = str(value or '').strip().lower()
    if normalized not in {'approve', 'reject'}:
      raise ValueError('decision must be approve or reject')
    return normalized


class MemoryImportPayload(BaseModel):
  model_config = ConfigDict(extra='forbid')

  format: str
  version: int = Field(ge=1)
  docs: list[MemoryDocPayload] = Field(min_length=1, max_length=5000)
  scope: str = 'workspace'
  workspace_id: str | None = None
  session_id: str | None = None
  conflict: str = 'skip'

  @field_validator('format')
  @classmethod
  def validate_format(cls, value: str) -> str:
    if value != 'yuizaki-memory-export':
      raise ValueError('format must be yuizaki-memory-export')
    return value

  @field_validator('scope')
  @classmethod
  def validate_scope(cls, value: str) -> str:
    return _validate_scope(value) or 'workspace'

  @field_validator('conflict')
  @classmethod
  def validate_conflict(cls, value: str) -> str:
    normalized = str(value or '').strip().lower()
    if normalized not in {'skip'}:
      raise ValueError('conflict must be skip')
    return normalized


class MemoryRollbackPayload(BaseModel):
  model_config = ConfigDict(extra='forbid')
  revision: int = Field(ge=1)
  reason: str | None = None
  session_id: str | None = None


class MemoryMaintenancePayload(BaseModel):
  model_config = ConfigDict(extra='forbid')

  scope: str | None = None
  workspace_id: str | None = None
  session_id: str | None = None
  working_retention_days: int = Field(default=14, ge=1, le=365)
  low_quality_threshold: float = Field(default=0.55, ge=0, le=1)
  include_stale_working: bool = True
  include_low_quality: bool = True
  include_exact_duplicates: bool = True

  @field_validator('scope')
  @classmethod
  def validate_scope(cls, value: str | None) -> str | None:
    return _validate_scope(value)


class MemoryMaintenanceApplyPayload(MemoryMaintenancePayload):
  confirmation: str | None = None
  preview_token: str | None = Field(default=None, pattern=r'^[0-9a-f]{64}$')


class MemoryAddPayload(BaseModel):
  model_config = ConfigDict(extra='forbid')

  text: str
  type: str | None = None
  memory_role: str | None = None
  layer: str | None = None
  importance: float | None = None
  metadata: dict[str, Any] = Field(default_factory=dict)
  session_id: str | None = None
  workspace_id: str | None = None
  scope: str | None = None
  confidence: float | None = None
  confidence_source: str | None = None
  source_kind: str | None = None
  source_id: str | None = None
  turn_id: str | None = None
  evidence: Any = None
  confidence_history: list[dict[str, Any]] | None = None
  dedupe: bool = True
  dedupe_threshold: float = Field(default=0.92, ge=0, le=1)

  @field_validator('scope')
  @classmethod
  def validate_scope(cls, value: str | None) -> str | None:
    return _validate_scope(value)

  @field_validator('layer')
  @classmethod
  def validate_layer(cls, value: str | None) -> str | None:
    return _validate_layer(value)

  @field_validator('memory_role')
  @classmethod
  def validate_memory_role(cls, value: str | None) -> str | None:
    return _validate_memory_role(value)

  @field_validator('importance', 'confidence')
  @classmethod
  def validate_unit(cls, value: float | None) -> float | None:
    return _validate_unit_field(value)


class MemoryRagQueryPayload(BaseModel):
  model_config = ConfigDict(extra='forbid')

  query: str
  top_k: int = Field(default=5, ge=1, le=50)
  memory_types: list[str] | None = None
  memory_role: str | None = None
  recency_weight: float = Field(default=0.2, ge=0, le=1)
  scope: str | None = None
  session_id: str | None = None
  workspace_id: str | None = None
  layers: list[str] | None = None
  expand_relations: bool = True
  relation_limit: int = Field(default=20, ge=0, le=100)
  relation_depth: int = Field(default=1, ge=1, le=3)
  context_budget_tokens: int = Field(default=1200, ge=128, le=32000)

  @field_validator('scope')
  @classmethod
  def validate_scope(cls, value: str | None) -> str | None:
    return _validate_scope(value)

  @field_validator('layers')
  @classmethod
  def validate_layers(cls, value: list[str] | None) -> list[str] | None:
    if value is None:
      return None
    layers: list[str] = []
    for item in value:
      layer = _validate_layer(item)
      if layer:
        layers.append(layer)
    return layers

  @field_validator('memory_role')
  @classmethod
  def validate_memory_role(cls, value: str | None) -> str | None:
    return _validate_memory_role(value)


def _payload_dict(payload: BaseModel) -> dict[str, Any]:
  data = payload.model_dump(exclude_none=True)
  if 'session_id' in data:
    data['session_id'] = _normalize_optional_session_id(data['session_id'])
  if 'workspace_id' in data:
    data['workspace_id'] = _normalize_optional_workspace_id(data['workspace_id'])
  return data


def _validate_scope(value: str | None) -> str | None:
  if value is None:
    return None
  normalized = value.strip()
  if normalized not in VALID_MEMORY_SCOPES:
    raise ValueError(f"scope must be one of {sorted(VALID_MEMORY_SCOPES)}")
  return normalized


def _require_session_id(scope: str | None, session_id: str | None) -> None:
  if scope == 'session' and not _normalize_optional_session_id(session_id):
    raise ValueError('session_id is required for session scope')


def _validate_write_scope(scope: str | None, session_id: str | None) -> None:
  resolved_scope = _validate_scope(scope) if scope else ('session' if session_id else None)
  _require_session_id(resolved_scope, session_id)


def _validate_layer(value: str | None) -> str | None:
  if value is None:
    return None
  normalized = str(value).strip()
  if normalized not in VALID_MEMORY_LAYERS:
    raise ValueError(f"layer must be one of {sorted(VALID_MEMORY_LAYERS)}")
  return normalized


def _validate_memory_role(value: str | None) -> str | None:
  if value is None:
    return None
  normalized = value.strip()
  if normalized not in VALID_MEMORY_ROLES:
    raise ValueError(f"memory_role must be one of {sorted(VALID_MEMORY_ROLES)}")
  return normalized


def _validate_unit_field(value: float | None) -> float | None:
  if value is None:
    return None
  if value < 0 or value > 1:
    raise ValueError("value must be between 0 and 1")
  return value


def _normalize_optional_workspace_id(value: Any) -> str | None:
  normalized = str(value or '').strip()
  return normalized or None


def _normalize_optional_session_id(value: Any) -> str | None:
  return _normalize_optional_workspace_id(value)
