"""Runtime context injection and workspace binding for the Socket.IO server."""
from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol, cast

from modules.agent import PerceptionProviderSpec, PerceptionRequest
from modules.agent.context import AgentRequestContext
from modules.agent.message_metadata import normalize_visible_message_metadata
from modules.agent.runtime_context import RuntimeContext
from modules.agent.turn_service import is_turn_service_perception_request
from socket_server_payloads import _as_text
from socket_server_persistence import (
    persist_chat_exchange,
    persist_message_metadata,
    resolve_turn_message_ids,
)

logger = logging.getLogger("socket-server")
JsonDict = dict[str, object]


class WorkspaceCompanionRepository(Protocol):
    def get_workspace_companion(self, workspace_id: str) -> dict[str, Any] | None: ...
    def list_workspaces(self) -> list[dict[str, Any]]: ...
    def save_message(
        self,
        session_id: str,
        role: str,
        content: str,
        tokens: int = 0,
        model: str = "",
        workspace_id: str = "default",
    ) -> dict[str, Any]: ...


RelationshipEventWriter = Callable[[JsonDict], None]
RelationshipHistoryProvider = Callable[[], list[JsonDict]]
RelationshipSummaryProvider = Callable[[], JsonDict]
ActiveWorkspaceProvider = Callable[[], str]


@dataclass
class SocketRuntimeContext:
    db_repo: WorkspaceCompanionRepository | None = None
    relationship_event_writer: RelationshipEventWriter | None = None
    relationship_history_provider: RelationshipHistoryProvider | None = None
    relationship_summary_provider: RelationshipSummaryProvider | None = None
    active_workspace_provider: ActiveWorkspaceProvider | None = None


class SocketRuntimeContextMixin:
    def inject_runtime_context(
        self,
        *,
        db_repo: WorkspaceCompanionRepository | None = None,
        relationship_event_writer: RelationshipEventWriter | None = None,
        relationship_history_provider: RelationshipHistoryProvider | None = None,
        relationship_summary_provider: RelationshipSummaryProvider | None = None,
        active_workspace_provider: ActiveWorkspaceProvider | None = None,
    ) -> None:
        self.runtime_context = SocketRuntimeContext(
            db_repo=db_repo,
            relationship_event_writer=relationship_event_writer,
            relationship_history_provider=relationship_history_provider,
            relationship_summary_provider=relationship_summary_provider,
            active_workspace_provider=active_workspace_provider,
        )
        workspace_ids = {self._active_workspace_id()}
        list_workspaces = getattr(db_repo, "list_workspaces", None)
        if callable(list_workspaces):
            try:
                workspace_records = cast(
                    Callable[[], list[dict[str, Any]]],
                    list_workspaces,
                )()
                workspace_ids.update(
                    str(item.get("id") or "").strip()
                    for item in workspace_records
                    if isinstance(item, dict) and str(item.get("id") or "").strip()
                )
            except Exception:
                logger.exception("Failed to enumerate workspace projection contexts")
        for workspace_id in workspace_ids:
            self._register_projection_runtime_context(workspace_id, replace_existing=True)

    def _register_projection_runtime_context(
        self,
        workspace_id: str,
        *,
        replace_existing: bool = False,
    ) -> None:
        registry = self.runtime.runtime_context_registry
        normalized_workspace_id = str(workspace_id or "").strip()
        if registry is None or not normalized_workspace_id:
            return
        current = registry.get(normalized_workspace_id)
        if current is not None and not replace_existing:
            return
        relationship_writer = self.runtime_context.relationship_event_writer
        writer_factory = getattr(relationship_writer, "for_workspace", None)
        if callable(writer_factory):
            relationship_writer = cast(
                RelationshipEventWriter,
                writer_factory(normalized_workspace_id),
            )
        projection_extras: dict[str, Any] = {
            "shared_workspace_projection_repository": self.runtime_context.db_repo is not None,
        }
        if callable(writer_factory):
            projection_extras["relationship_writer_factory"] = writer_factory
        runtime_context = RuntimeContext(
            workspace_id=normalized_workspace_id,
            db_repo=self.runtime_context.db_repo,
            relationship_event_writer=relationship_writer,
            relationship_history_provider=self.runtime_context.relationship_history_provider,
            relationship_summary_provider=self.runtime_context.relationship_summary_provider,
            llm_client=self.llm_client,
            vision_llm_client=self.vision_llm_client,
            tts_client=self.tts_client,
            asr_manager=self.asr_manager,
            ocr_client=self.ocr_client,
            tool_registry=self.tool_registry,
            tool_executor=self.tool_executor,
            step_executor=self.step_executor,
            turn_service=self.turn_service,
            extras=projection_extras,
        )
        if current is None:
            registry.register(runtime_context)
        else:
            registry.swap(runtime_context, expected_revision=current.revision)

    def _active_workspace_id(self) -> str:
        provider = self.runtime_context.active_workspace_provider
        if provider is None:
            return "default"
        try:
            return str(provider() or "default").strip() or "default"
        except Exception:
            logger.exception("Failed to resolve active workspace id")
            return "default"

    def _active_interruption_epoch(self) -> int:
        return self._interruption_epoch

    def _authorize_perception_request(
        self,
        request: PerceptionRequest,
        spec: PerceptionProviderSpec,
    ) -> bool:
        generation = (
            self.generation_mgr.get(request.session_id)
            if self.generation_mgr is not None
            else None
        )
        return (
            is_turn_service_perception_request(request)
            and _as_text(request.metadata.get("sid")) in self.sessions
            and request.workspace_id == self._active_workspace_id()
            and request.interruption_epoch == self._interruption_epoch
            and generation is not None
            and generation.generation_id == request.generation_id
            and self.perception_consent_authority.consume(request, spec)
        )

    def _resolve_socket_workspace_id(self, requested_workspace_id: str | None) -> tuple[str | None, bool]:
        requested = str(requested_workspace_id or "").strip()
        if self.runtime_context.active_workspace_provider is None:
            return requested or None, True
        active_workspace_id = self._active_workspace_id()
        if requested and requested != active_workspace_id:
            return None, False
        return active_workspace_id, True

    def _persist_chat_exchange(
        self,
        *,
        session_id: str,
        workspace_id: str | None,
        messages: list[dict[str, str]],
        assistant_text: str,
        model: str | None = None,
        turn_id: str | None = None,
    ) -> dict[str, int | None]:
        return persist_chat_exchange(
            self.runtime_context.db_repo,
            session_id=session_id,
            workspace_id=workspace_id,
            messages=messages,
            assistant_text=assistant_text,
            model=model,
            turn_id=turn_id,
        )

    def _resolve_turn_message_ids(
        self,
        ctx: AgentRequestContext | None,
    ) -> dict[str, int | None]:
        db_repo = ctx.extra.get("db_repo") if ctx is not None else None
        return resolve_turn_message_ids(
            ctx,
            db_repo=db_repo or self.runtime_context.db_repo,
            turn_service=self._active_turn_service(),
        )

    @staticmethod
    def _visible_message_metadata(action_envelope: dict[str, Any] | None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        return normalize_visible_message_metadata(action_envelope)

    def _persist_message_metadata(self, message_id: int | None, action_envelope: dict[str, Any] | None) -> None:
        persist_message_metadata(self.runtime_context.db_repo, message_id, action_envelope)

    def _bind_ctx_runtime(
        self,
        ctx: AgentRequestContext,
        *,
        include_visual: bool = False,
        expected_visual_frame_id: str | None = None,
    ) -> None:
        """将 runtime_context 注入到 AgentRequestContext.extra（消除三处重复）。"""
        bound_workspace_id = ctx.workspace_id or self._active_workspace_id()
        if not ctx.permission_scope or ctx.permission_scope.startswith('socket:'):
            ctx.permission_scope = f'workspace:{bound_workspace_id}'
        self._register_projection_runtime_context(bound_workspace_id)
        bindings = {
            "db_repo": self.runtime_context.db_repo,
            "relationship_event_writer": self.runtime_context.relationship_event_writer,
            "relationship_history": self.runtime_context.relationship_history_provider() if self.runtime_context.relationship_history_provider else [],
            "relationship_summary": self.runtime_context.relationship_summary_provider() if self.runtime_context.relationship_summary_provider else {},
            "active_workspace_id": bound_workspace_id,
            "retrieved_chunks": [],
        }
        ctx.extra["runtime_bindings"] = bindings
        ctx.extra["db_repo"] = bindings["db_repo"]
        ctx.extra["relationship_event_writer"] = bindings["relationship_event_writer"]
        ctx.extra["relationship_history"] = bindings["relationship_history"]
        ctx.extra["relationship_summary"] = bindings["relationship_summary"]
        ctx.extra["job_event_log"] = self.job_events
        if include_visual and expected_visual_frame_id is not None:
            visual_frame = self._latest_visual_frame_for_sid(ctx.sid)
            if visual_frame is not None and self._visual_frame_matches_context(
                visual_frame,
                ctx,
                expected_frame_id=expected_visual_frame_id,
            ):
                ctx.extra["latest_visual_frame"] = visual_frame
