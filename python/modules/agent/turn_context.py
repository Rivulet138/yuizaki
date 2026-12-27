"""Build semantic turn contexts and normalize their execution identity."""

from __future__ import annotations

import hashlib
import json
import math
import uuid
from collections.abc import Mapping
from copy import deepcopy
from dataclasses import asdict, is_dataclass
from typing import Any, ClassVar

from .context import AgentRequestContext
from .turn_contracts import (
    VALID_TURN_TRIGGERS,
    SemanticTurnRequest,
    TurnTrigger,
    _optional_text,
)


def _strict_json_value(value: Any, *, path: str = "$") -> Any:
    """Return a JSON-shaped value or reject ambiguous fingerprint input."""

    if is_dataclass(value) and not isinstance(value, type):
        value = asdict(value)
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise TypeError(f"semantic execution input must contain finite JSON numbers at {path}")
        return value
    if isinstance(value, list):
        return [
            _strict_json_value(item, path=f"{path}[{index}]")
            for index, item in enumerate(value)
        ]
    if isinstance(value, Mapping):
        normalized: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise TypeError(f"semantic execution input requires string keys at {path}")
            normalized[key] = _strict_json_value(item, path=f"{path}.{key}")
        return normalized
    raise TypeError(
        f"semantic execution input must be JSON-serializable at {path}; "
        f"got {type(value).__name__}"
    )


class TurnContextMixin:
    """Request conversion, context options, and semantic identity."""

    _CONTEXT_OPTION_FIELDS = frozenset({
        "temperature", "top_p", "top_k", "min_p", "frequency_penalty",
        "presence_penalty", "repetition_penalty", "max_tokens", "model",
        "reasoning_effort", "thinking_mode", "response_mode", "mcp_enabled",
        "web_search_enabled", "prompt_profile", "pet_control_context", "llm_client",
        "generation_mgr", "tool_registry", "tool_executor", "step_executor",
        "scheduler", "trace_store", "plugin_manager", "permission_request_cb",
        "permission_scope", "autonomy_mode",
    })
    _RUNTIME_CONTEXT_OPTION_FIELDS = frozenset({
        "llm_client", "generation_mgr", "tool_registry", "tool_executor",
        "step_executor", "scheduler", "trace_store", "plugin_manager",
        "permission_request_cb",
    })
    # Caller- or binder-provided extension values that alter planning, prompt
    # assembly, model routing, tool selection, or execution limits. Everything
    # else in ``extra`` is runtime plumbing and must not destabilize replay.
    _SEMANTIC_EXTRA_FIELDS = frozenset({
        "additional_prompt_blocks",
        "allowed_mcp_server_names",
        "allowed_tool_names",
        "configured_budget",
        "execution_mode",
        "force_tool_loop",
        "max_iterations",
        "max_retries",
        "max_tool_calls",
        "memory_sources",
        "model_provider",
        "preferred_tool_names",
        "prefetched_tool_candidates",
        "provider",
        "provider_name",
        "recent_signal_docs",
        "relationship_history",
        "relationship_summary",
        "retrieved_chunks",
        "retry_budget",
        "retry_limit",
        "route",
        "routing_mode",
        "runtime_revision",
        "streaming_tool_max_iterations",
        "system_prompt",
        "system_prompt_modifier",
        "tool_budget",
        "workspace_mcp_preset",
        "workspace_plugin_preset",
        "workspace_tool_preset",
    })
    _PROJECTION_EXTRA_FIELDS = frozenset({
        "acceptance_id",
        "conversation_id",
        "goal_id",
        "heartbeat_opportunity_id",
        "invocation_source",
        "job_id",
        "operation_id",
        "opportunity_id",
        "owner_agent_id",
        "owner_agent_role",
        "route_reason",
        "run_id",
        "source",
        "source_id",
        "source_kind",
        "stream_draft",
        "task_id",
        "task_mode",
        "task_name",
        "recovery_id",
        "recovery_attempt",
        "recovery_source",
    })
    _PROJECTION_NESTED_FIELDS: ClassVar[dict[str, frozenset[str]]] = {
        "heartbeat_opportunity": frozenset({
            "goal_id",
            "job_id",
            "opportunity_id",
            "request_id",
            "session_id",
            "source_id",
            "source_kind",
            "workspace_id",
        }),
        "job_outcome": frozenset({
            "conversation_id",
            "job_id",
            "operation_id",
            "owner_agent_id",
            "owner_agent_role",
            "route_reason",
            "run_id",
            "status",
            "task_id",
            "task_mode",
            "task_name",
        }),
        "job_terminal": frozenset({
            "conversation_id",
            "job_id",
            "operation_id",
            "owner_agent_id",
            "owner_agent_role",
            "route_reason",
            "run_id",
            "status",
            "task_id",
            "task_mode",
            "task_name",
        }),
    }


    @staticmethod
    def _coerce_request(request: SemanticTurnRequest | Mapping[str, Any]) -> SemanticTurnRequest:
        return request if isinstance(request, SemanticTurnRequest) else SemanticTurnRequest.from_mapping(request)

    def request_from_context(
        self,
        ctx: AgentRequestContext,
        *,
        trigger: TurnTrigger | str | None = None,
    ) -> SemanticTurnRequest:
        """Project an already-built transport context without dropping runtime ports."""
        if not isinstance(ctx, AgentRequestContext):
            raise TypeError("request_from_context expects AgentRequestContext")
        resolved_trigger = self._trigger(trigger or str(ctx.extra.get("turn_trigger") or "http"))
        options = {
            name: getattr(ctx, name)
            for name in self._CONTEXT_OPTION_FIELDS
            if hasattr(ctx, name)
        }
        extra = dict(ctx.extra)
        extra["turn_trigger"] = resolved_trigger
        return SemanticTurnRequest(
            session_id=ctx.session_id,
            messages=deepcopy(ctx.messages),
            request_id=ctx.request_id,
            workspace_id=ctx.workspace_id,
            sid=ctx.sid,
            turn_id=_optional_text(ctx.turn_id) or _optional_text(ctx.extra.get("turn_id")) or f"turn:{ctx.request_id or ctx.session_id}",
            generation_id=_optional_text(ctx.generation_id) or _optional_text(ctx.extra.get("generation_id")),
            interruption_epoch=max(0, int(ctx.interruption_epoch or ctx.extra.get("interruption_epoch", 0) or 0)),
            context_options=options,
            extra=extra,
        )

    @staticmethod
    def _trigger(value: str) -> TurnTrigger:
        trigger = str(value or "").strip().lower()
        if trigger not in VALID_TURN_TRIGGERS:
            raise ValueError(f"unsupported turn trigger: {trigger or '<empty>'}")
        return trigger  # type: ignore[return-value]

    def build_context(
        self,
        trigger: TurnTrigger | str,
        request: SemanticTurnRequest | Mapping[str, Any],
    ) -> AgentRequestContext:
        normalized_trigger = self._trigger(trigger)
        semantic = self._coerce_request(request)
        session_id = semantic.session_id.strip()
        if not session_id:
            raise ValueError("semantic turn session_id is required")
        request_id = semantic.request_id or f"turn_{uuid.uuid4().hex[:16]}"
        turn_id = semantic.turn_id or f"turn:{request_id}"
        generation_id = semantic.generation_id or f"generation:{turn_id}"
        options = {
            key: value if key in self._RUNTIME_CONTEXT_OPTION_FIELDS else deepcopy(value)
            for key, value in semantic.context_options.items()
            if key in self._CONTEXT_OPTION_FIELDS
        }
        unknown_options = sorted(set(semantic.context_options) - self._CONTEXT_OPTION_FIELDS)
        if unknown_options:
            raise ValueError(f"unsupported semantic turn context options: {', '.join(unknown_options)}")
        # ``extra`` is the established runtime extension point and may hold
        # repositories, cancellation signals, locks, or callbacks. Preserve
        # those references while copying only the container itself.
        extra = dict(semantic.extra)
        extra.update({
            "turn_trigger": normalized_trigger,
            "turn_id": turn_id,
            "generation_id": generation_id,
            "interruption_epoch": max(0, int(semantic.interruption_epoch)),
        })
        return AgentRequestContext(
            sid=semantic.sid or normalized_trigger,
            session_id=session_id,
            request_id=request_id,
            turn_id=turn_id,
            generation_id=generation_id,
            interruption_epoch=max(0, int(semantic.interruption_epoch)),
            messages=[deepcopy(item) for item in semantic.messages],
            workspace_id=semantic.workspace_id,
            extra=extra,
            **options,
        )

    @classmethod
    def semantic_projection_identity(cls, ctx: AgentRequestContext) -> dict[str, Any]:
        projection: dict[str, Any] = {
            "trigger": str(ctx.extra.get("turn_trigger") or "").strip().lower(),
            "flat": {
                name: ctx.extra[name]
                for name in sorted(cls._PROJECTION_EXTRA_FIELDS)
                if name in ctx.extra
            },
            "nested": {},
        }
        nested = projection["nested"]
        if not isinstance(nested, dict):
            raise TypeError("semantic projection identity nested payload must be an object")
        for container_name, fields in sorted(cls._PROJECTION_NESTED_FIELDS.items()):
            candidate = ctx.extra.get(container_name)
            if candidate is None:
                continue
            if not isinstance(candidate, Mapping):
                raise TypeError(
                    f"semantic projection identity {container_name} must be an object"
                )
            nested[container_name] = {
                name: candidate[name]
                for name in sorted(fields)
                if name in candidate
            }
        normalized = _strict_json_value(projection)
        if not isinstance(normalized, dict):
            raise TypeError("semantic projection identity must be a JSON object")
        return normalized

    @classmethod
    def semantic_execution_input(cls, ctx: AgentRequestContext) -> dict[str, Any]:
        canonical = {
            "workspace_id": ctx.workspace_id,
            "session_id": ctx.session_id,
            "request_id": ctx.request_id,
            "turn_id": ctx.turn_id,
            "generation_id": ctx.generation_id,
            "interruption_epoch": ctx.interruption_epoch,
            "messages": ctx.messages,
            "autonomy_mode": ctx.autonomy_mode,
            "model": ctx.model,
            "reasoning_effort": ctx.reasoning_effort,
            "thinking_mode": ctx.thinking_mode,
            "response_mode": ctx.response_mode,
            "temperature": ctx.temperature,
            "top_p": ctx.top_p,
            "top_k": ctx.top_k,
            "min_p": ctx.min_p,
            "frequency_penalty": ctx.frequency_penalty,
            "presence_penalty": ctx.presence_penalty,
            "repetition_penalty": ctx.repetition_penalty,
            "max_tokens": ctx.max_tokens,
            "mcp_enabled": ctx.mcp_enabled,
            "web_search_enabled": ctx.web_search_enabled,
            "prompt_profile": ctx.prompt_profile,
            "pet_control_context": ctx.pet_control_context,
            "permission_scope": ctx.permission_scope,
            "execution_extra": {
                name: ctx.extra[name]
                for name in sorted(cls._SEMANTIC_EXTRA_FIELDS)
                if name in ctx.extra
            },
            "projection_identity": cls.semantic_projection_identity(ctx),
        }
        normalized = _strict_json_value(canonical)
        if not isinstance(normalized, dict):
            raise TypeError("semantic execution input must be a JSON object")
        return normalized

    @classmethod
    def semantic_fingerprint(cls, ctx: AgentRequestContext) -> str:
        canonical = cls.semantic_execution_input(ctx)
        encoded = json.dumps(
            canonical,
            allow_nan=False,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(encoded.encode("utf-8")).hexdigest()

    @staticmethod
    def idempotency_key(ctx: AgentRequestContext) -> str:
        identity = "|".join((
            str(ctx.workspace_id or ""),
            ctx.session_id,
            str(ctx.request_id or ""),
            str(ctx.turn_id or ""),
            str(ctx.generation_id or ""),
            str(ctx.interruption_epoch),
        ))
        return "turn:" + hashlib.sha256(identity.encode("utf-8")).hexdigest()[:40]

    @staticmethod
    def _normalize_context_identity(
        trigger: TurnTrigger,
        ctx: AgentRequestContext,
    ) -> AgentRequestContext:
        ctx.sid = str(ctx.sid or trigger).strip() or trigger
        ctx.session_id = str(ctx.session_id or "").strip()
        if not ctx.session_id:
            raise ValueError("semantic turn session_id is required")
        ctx.workspace_id = _optional_text(ctx.workspace_id)
        ctx.request_id = _optional_text(ctx.request_id) or f"turn_{uuid.uuid4().hex[:16]}"
        ctx.turn_id = (
            _optional_text(ctx.turn_id)
            or _optional_text(ctx.extra.get("turn_id"))
            or f"turn:{ctx.request_id}"
        )
        ctx.generation_id = (
            _optional_text(ctx.generation_id)
            or _optional_text(ctx.extra.get("generation_id"))
            or f"generation:{ctx.turn_id}"
        )
        ctx.interruption_epoch = max(
            0,
            int(ctx.interruption_epoch or ctx.extra.get("interruption_epoch", 0) or 0),
        )
        ctx.extra["turn_trigger"] = trigger
        ctx.extra["turn_id"] = ctx.turn_id
        ctx.extra["generation_id"] = ctx.generation_id
        ctx.extra["interruption_epoch"] = ctx.interruption_epoch
        return ctx
