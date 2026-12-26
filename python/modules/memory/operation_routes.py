"""Memory operation-ledger route registration."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException

from .route_state import MemoryState


def register_memory_operations_route(
    router: APIRouter,
    state: MemoryState,
    *,
    normalize_session_id: Callable[[Any], str | None],
    validate_scope: Callable[[Any], str | None],
    require_session_id: Callable[[str, str | None], None],
    resolve_workspace_id: Callable[..., str | None],
    run_store_call: Callable[..., Any],
) -> None:
    @router.get("/operations")
    async def list_operations(
      document_id: str | None = None,
      scope: str | None = None,
      workspace_id: str | None = None,
      session_id: str | None = None,
      limit: int = 100,
    ) -> dict[str, Any]:
      """Return the explainable lifecycle ledger for memory mutations."""
      session_id = normalize_session_id(session_id)
      try:
        resolved_scope = validate_scope(scope) or 'workspace'
        require_session_id(resolved_scope, session_id)
        resolved_workspace_id = resolve_workspace_id(
          workspace_id,
          scope=resolved_scope,
          default_for_workspace_scope=True,
        )
      except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
      bounded_limit = max(1, min(500, int(limit)))
      reader = getattr(state.store, 'list_operations', None)
      if callable(reader):
        operations = await run_store_call(
          reader,
          document_id=document_id,
          scope=resolved_scope,
          workspace_id=resolved_workspace_id,
          session_id=session_id,
          limit=bounded_limit,
        )
      else:
        operations = state.operation_log.list(
          document_id=document_id,
          scope=resolved_scope,
          workspace_id=resolved_workspace_id,
          session_id=session_id,
          limit=bounded_limit,
        )
      return {
        'status': 'ok',
        'operations': operations,
        'count': len(operations),
        'scope': resolved_scope,
        'workspace_id': resolved_workspace_id,
        'session_id': session_id,
      }

