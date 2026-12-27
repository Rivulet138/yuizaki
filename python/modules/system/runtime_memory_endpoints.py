"""Memory recall requests bound to the live companion context."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi.responses import JSONResponse


def build_memory_pipeline_query_endpoint(
    *,
    retrieval_pipeline_provider: Callable[[], Any],
    active_workspace_id_provider: Callable[[], str],
    db_repo_provider: Callable[[], Any],
    relationship_summary_provider: Callable[[], dict[str, Any]],
    companion_runtime_provider: Callable[[int], dict[str, Any]],
    build_memory_query_request: Callable[..., Any],
) -> Callable[[str, str | None, str | None, str | None, str | None, int], JSONResponse | Any]:
    def _endpoint(
        query: str,
        session_id: str | None = None,
        workspace_id: str | None = None,
        scope: str | None = None,
        layers: str | None = None,
        top_k: int = 5,
    ) -> JSONResponse | Any:
        retrieval_pipeline = retrieval_pipeline_provider()
        if retrieval_pipeline is None:
            return JSONResponse({"error": "retrieval_pipeline_not_initialized"}, status_code=503)

        request = build_memory_query_request_payload(
            query=query,
            session_id=session_id,
            workspace_id=workspace_id,
            scope=scope,
            layers=layers,
            top_k=top_k,
            active_workspace_id_provider=active_workspace_id_provider,
            db_repo_provider=db_repo_provider,
            relationship_summary_provider=relationship_summary_provider,
            companion_runtime_provider=companion_runtime_provider,
            build_memory_query_request=build_memory_query_request,
        )
        return retrieval_pipeline.recall(request)

    return _endpoint


def build_memory_query_request_payload(
    *,
    query: str,
    session_id: str | None,
    workspace_id: str | None,
    scope: str | None,
    layers: str | None,
    top_k: int,
    active_workspace_id_provider: Callable[[], str],
    db_repo_provider: Callable[[], Any],
    relationship_summary_provider: Callable[[], dict[str, Any]],
    companion_runtime_provider: Callable[[int], dict[str, Any]],
    build_memory_query_request: Callable[..., Any],
) -> Any:
    db_repo = db_repo_provider()
    relationship_summary = relationship_summary_provider() or {}
    companion = db_repo.get_workspace_companion(active_workspace_id_provider()) if db_repo else {}
    runtime_snapshot = companion_runtime_provider(6)
    recent_signal_kinds = [
        str(item.get("kind") or "")
        for item in (runtime_snapshot.get("memory_state", {}).get("recent_signals", []) or [])
        if isinstance(item, dict)
    ]
    return build_memory_query_request(
        query=query,
        session_id=session_id,
        workspace_id=workspace_id,
        scope=scope,
        layers=layers,
        top_k=top_k,
        support_style=(companion or {}).get("support_style") if isinstance(companion, dict) else None,
        relationship_stage=relationship_summary.get("relationship_stage"),
        milestone_salience=relationship_summary.get("milestone_salience"),
        recent_signal_kinds=recent_signal_kinds,
    )
