"""Memory retrieval route registration."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from starlette.concurrency import run_in_threadpool

from .backend import MemorySearchIncompleteError
from .payloads import (
  MemoryRagQueryPayload,
  _mark_deprecated,
  _normalize_optional_session_id,
  _require_session_id,
)
from .pipeline import RetrievalPipeline
from .route_state import MemoryState
from .schema import RetrievalRequest


def register_memory_query_routes(
  router: APIRouter,
  state: MemoryState,
  *,
  resolve_request_workspace_id: Callable[..., str | None],
) -> None:
    async def _execute_rag_query(payload: MemoryRagQueryPayload) -> dict[str, Any]:
      query = str(payload.query or "")
      top_k = int(payload.top_k or 5)
      memory_types = payload.memory_types
      recency_weight = float(payload.recency_weight)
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
      request = RetrievalRequest(
        query=query,
        scope=resolved_scope,
        session_id=session_id,
        workspace_id=resolved_workspace_id,
        top_k=top_k,
        layers=payload.layers or ['profile', 'working', 'episodic', 'relationship', 'reflective', 'semantic'],
        memory_types=memory_types,
        memory_role=payload.memory_role,
        recency_weight=recency_weight,
        relation_expansion=payload.expand_relations,
        relation_limit=payload.relation_limit,
        relation_depth=payload.relation_depth,
        context_budget_tokens=payload.context_budget_tokens,
      )
      pipeline = state.pipeline or RetrievalPipeline(state.store)
      try:
        result = await run_in_threadpool(pipeline.recall, request)
      except MemorySearchIncompleteError as exc:
        raise HTTPException(status_code=503, detail=exc.to_detail()) from exc
      result["query"] = query
      return result

    @router.post("/query")
    async def rag_query(payload: MemoryRagQueryPayload) -> dict[str, Any]:
      """Canonical memory retrieval endpoint."""
      return await _execute_rag_query(payload)

    @router.post("/rag/query", deprecated=True)
    async def legacy_rag_query(payload: MemoryRagQueryPayload, response: Response) -> dict[str, Any]:
      """Compatibility alias for clients migrating to ``/memory/query``."""
      _mark_deprecated(response)
      return await _execute_rag_query(payload)
