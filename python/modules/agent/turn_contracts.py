"""Transport-neutral contracts for semantic turn execution."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any, Literal

from .context import AgentPipelineResult, AgentRequestContext, TerminalTurnOutcome

TurnTrigger = Literal["http", "socket", "voice", "scheduler", "heartbeat", "recovery"]
VALID_TURN_TRIGGERS = frozenset({"http", "socket", "voice", "scheduler", "heartbeat", "recovery"})

TurnRunner = Callable[[AgentRequestContext], AgentPipelineResult | Awaitable[AgentPipelineResult]]
TurnStreamingRunner = Callable[
    [AgentRequestContext, Any, Any],
    AgentPipelineResult | Awaitable[AgentPipelineResult],
]
TurnFinalizer = Callable[
    [AgentRequestContext, AgentPipelineResult],
    AgentPipelineResult | Awaitable[AgentPipelineResult],
]
TurnPersister = Callable[["TurnCommit"], Any | Awaitable[Any]]
TurnLoader = Callable[[str], Mapping[str, Any] | None | Awaitable[Mapping[str, Any] | None]]
TurnClaimer = Callable[[str, str, str, float], Mapping[str, Any] | Awaitable[Mapping[str, Any]]]
TurnClaimRenewer = Callable[[str, str, int, float], bool | Awaitable[bool]]
TurnClaimReleaser = Callable[[str, str, int], bool | Awaitable[bool]]
TurnDispatcher = Callable[["TurnCommit"], Any | Awaitable[Any]]
TurnReplayDeliverer = Callable[
    [AgentRequestContext, AgentPipelineResult],
    Any | Awaitable[Any],
]
TurnContextBinder = Callable[
    [AgentRequestContext],
    AgentRequestContext | Awaitable[AgentRequestContext],
]


@dataclass(frozen=True)
class SemanticTurnRequest:
    """Transport-neutral input shared by every semantic turn entry point."""

    session_id: str
    messages: tuple[dict[str, Any], ...] | list[dict[str, Any]]
    request_id: str | None = None
    workspace_id: str | None = None
    sid: str | None = None
    turn_id: str | None = None
    generation_id: str | None = None
    interruption_epoch: int = 0
    context_options: Mapping[str, Any] = field(default_factory=dict)
    extra: Mapping[str, Any] = field(default_factory=dict)

    @classmethod
    def from_mapping(cls, value: Mapping[str, Any]) -> SemanticTurnRequest:
        messages = value.get("messages")
        if not isinstance(messages, (list, tuple)):
            raise TypeError("semantic turn messages must be a list or tuple")
        return cls(
            session_id=str(value.get("session_id") or value.get("sessionId") or "").strip(),
            messages=tuple(deepcopy(item) for item in messages if isinstance(item, dict)),
            request_id=_optional_text(value.get("request_id") or value.get("requestId")),
            workspace_id=_optional_text(value.get("workspace_id") or value.get("workspaceId")),
            sid=_optional_text(value.get("sid")),
            turn_id=_optional_text(value.get("turn_id") or value.get("turnId")),
            generation_id=_optional_text(value.get("generation_id") or value.get("generationId")),
            interruption_epoch=max(0, int(value.get("interruption_epoch") or value.get("interruptionEpoch") or 0)),
            context_options=dict(value.get("context_options") or value.get("contextOptions") or {}),
            extra=dict(value.get("extra") or {}),
        )


@dataclass
class TurnCommit:
    """One finalized semantic result and its single persistence outcome."""

    idempotency_key: str
    semantic_fingerprint: str
    trigger: TurnTrigger
    context: AgentRequestContext
    result: AgentPipelineResult
    persisted: bool = False
    persistence_result: Any = None
    claim_owner: str | None = None
    claim_fencing_token: int | None = None
    replayed: bool = False
    outcome: TerminalTurnOutcome = "completed"
    retryable: bool = False
    configured_budget: dict[str, Any] = field(default_factory=dict)
    consumed_usage: dict[str, Any] = field(default_factory=dict)
    # Persistence is authoritative.  A projection can remain pending in the
    # outbox without turning an already committed semantic turn into a failed
    # request or inviting a duplicate client retry.
    projection_pending: bool = False
    projection_error: str | None = None

    def __post_init__(self) -> None:
        self.outcome = self.result.outcome
        self.retryable = self.result.retryable
        self.configured_budget = deepcopy(self.result.configured_budget)
        self.consumed_usage = deepcopy(self.result.consumed_usage)


class TurnIdentityConflictError(RuntimeError):
    """Raised when one turn identity is reused with different semantic input."""


class TurnClaimLostError(RuntimeError):
    """Raised when an executor loses its durable claim before commit."""


@dataclass(frozen=True)
class TurnPorts:
    """Ports owned by the service boundary, independent of HTTP or Socket.IO."""

    run: TurnRunner
    run_streaming: TurnStreamingRunner | None = None
    finalize: TurnFinalizer | None = None
    persist: TurnPersister | None = None
    load: TurnLoader | None = None
    claim: TurnClaimer | None = None
    renew_claim: TurnClaimRenewer | None = None
    release_claim: TurnClaimReleaser | None = None
    dispatch: TurnDispatcher | None = None
    bind_context: TurnContextBinder | None = None

    @classmethod
    def from_pipeline(
        cls,
        pipeline: Any,
        *,
        persist: TurnPersister | None = None,
        load: TurnLoader | None = None,
        claim: TurnClaimer | None = None,
        renew_claim: TurnClaimRenewer | None = None,
        release_claim: TurnClaimReleaser | None = None,
        dispatch: TurnDispatcher | None = None,
        bind_context: TurnContextBinder | None = None,
    ) -> TurnPorts:
        # AgentPipeline.run already returns its finalized result, so wiring it
        # through this adapter must not invoke finalize_result a second time.
        return cls(
            run=pipeline.run,
            run_streaming=getattr(pipeline, "run_streaming", None),
            persist=persist,
            load=load,
            claim=claim,
            renew_claim=renew_claim,
            release_claim=release_claim,
            dispatch=dispatch,
            bind_context=bind_context,
        )


def _optional_text(value: Any) -> str | None:
    normalized = str(value or "").strip()
    return normalized or None
