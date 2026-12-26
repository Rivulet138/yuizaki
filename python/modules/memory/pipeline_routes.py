"""Compatibility memory pipeline route registration."""
from __future__ import annotations

from collections.abc import Callable

from fastapi import APIRouter, HTTPException, Response
from starlette.concurrency import run_in_threadpool

from .backend import MemorySearchIncompleteError
from .payloads import (
  _mark_deprecated,
  _normalize_optional_session_id,
  _normalize_optional_workspace_id,
  _require_session_id,
  _validate_scope,
)


def create_memory_pipeline_router(query_handler, get_active_workspace_id: Callable[[], str] | None = None) -> APIRouter:
  router = APIRouter(tags=["memory"])

  def _active_workspace_id() -> str | None:
    if get_active_workspace_id is None:
      return None
    return _normalize_optional_workspace_id(get_active_workspace_id()) or 'default'

  def _resolve_query_workspace_id(workspace_id: str | None, scope: str | None) -> str | None:
    requested = _normalize_optional_workspace_id(workspace_id)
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
    resolved_scope = scope or 'workspace'
    if active and not requested and resolved_scope in {'workspace', 'session'}:
      return active
    return requested

  @router.get("/api/memory/pipeline/query", deprecated=True)
  async def memory_pipeline_query(
    query: str,
    response: Response,
    session_id: str | None = None,
    workspace_id: str | None = None,
    scope: str | None = None,
    layers: str | None = None,
    top_k: int = 5,
  ):
    """Compatibility adapter; migrate callers to ``POST /memory/query``."""
    _mark_deprecated(response)
    session_id = _normalize_optional_session_id(session_id)
    try:
      resolved_scope = _validate_scope(scope) or 'workspace'
      _require_session_id(resolved_scope, session_id)
    except ValueError as exc:
      raise HTTPException(status_code=400, detail=str(exc)) from exc
    resolved_workspace_id = _resolve_query_workspace_id(workspace_id, resolved_scope)
    try:
      return await run_in_threadpool(
        query_handler,
        query=query,
        session_id=session_id,
        workspace_id=resolved_workspace_id,
        scope=resolved_scope,
        layers=layers,
        top_k=top_k,
      )
    except MemorySearchIncompleteError as exc:
      raise HTTPException(status_code=503, detail=exc.to_detail()) from exc

  return router
