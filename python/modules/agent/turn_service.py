"""Own the semantic-turn boundary shared by every transport.

TurnService is the only place that turns a pipeline result into a durable
commit.  HTTP, Socket.IO, scheduler and recovery callers may have different
event projections, but they share identity checks, persistence, claim fencing
and outbox dispatch here.  A projection failure therefore remains observable
without changing an already committed semantic outcome.
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Mapping
from copy import deepcopy
from typing import Any, Literal

from .context import (  # noqa: F401 - preserve the turn_service import surface
    AgentPipelineResult,
    AgentRequestContext,
    TerminalTurnOutcome,
)
from .perception import (
    PerceptionEvidence,
    PerceptionProviderRegistry,
    PerceptionRequest,
)
from .turn_context import (  # noqa: F401 - preserve the turn_service import surface
    TurnContextMixin,
    _strict_json_value,
)
from .turn_contracts import (
    VALID_TURN_TRIGGERS,  # noqa: F401 - preserve the turn_service import surface
    SemanticTurnRequest,
    TurnClaimer,
    TurnClaimLostError,  # noqa: F401 - preserve the turn_service import surface
    TurnClaimReleaser,
    TurnClaimRenewer,
    TurnCommit,
    TurnContextBinder,
    TurnDispatcher,
    TurnFinalizer,  # noqa: F401 - preserve the turn_service import surface
    TurnIdentityConflictError,
    TurnLoader,
    TurnPersister,
    TurnPorts,
    TurnReplayDeliverer,
    TurnRunner,
    TurnStreamingRunner,  # noqa: F401 - preserve the turn_service import surface
    TurnTrigger,
    _optional_text,
)
from .turn_persistence import (
    TurnPersistenceMixin,
    _await_durable,  # noqa: F401 - preserve the turn_service import surface
    _await_if_needed,
    logger,  # noqa: F401 - preserve the turn_service import surface
)

_TURN_SERVICE_PERCEPTION_GRANT = object()


def is_turn_service_perception_request(request: PerceptionRequest) -> bool:
    return request.metadata.get("_turn_service_grant") is _TURN_SERVICE_PERCEPTION_GRANT


class TurnService(TurnContextMixin, TurnPersistenceMixin):
    """Normalize, execute, finalize, and commit one semantic turn exactly once."""

    def __init__(
        self,
        ports: TurnPorts,
        *,
        perception_registry: PerceptionProviderRegistry | None = None,
        retained_commits: int = 256,
        claim_lease_seconds: float = 30.0,
        claim_wait_seconds: float = 30.0,
    ) -> None:
        self.ports = ports
        self.perception_registry = perception_registry
        self.retained_commits = max(1, int(retained_commits))
        self.claim_lease_seconds = max(0.1, float(claim_lease_seconds))
        self.claim_wait_seconds = max(0.1, float(claim_wait_seconds))
        self._commits: OrderedDict[str, TurnCommit] = OrderedDict()
        self._inflight: dict[str, asyncio.Task[TurnCommit]] = {}
        self._inflight_fingerprints: dict[str, str] = {}
        self._lock = asyncio.Lock()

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
        perception_registry: PerceptionProviderRegistry | None = None,
        retained_commits: int = 256,
        claim_lease_seconds: float = 30.0,
        claim_wait_seconds: float = 30.0,
    ) -> TurnService:
        """Factory used at an application runtime boundary for one pipeline."""
        return cls(
            TurnPorts.from_pipeline(
                pipeline,
                persist=persist,
                load=load,
                claim=claim,
                renew_claim=renew_claim,
                release_claim=release_claim,
                dispatch=dispatch,
                bind_context=bind_context,
            ),
            perception_registry=perception_registry,
            retained_commits=retained_commits,
            claim_lease_seconds=claim_lease_seconds,
            claim_wait_seconds=claim_wait_seconds,
        )

    async def _collect_perception(
        self,
        ctx: AgentRequestContext,
        *,
        provider_name: str,
        capability: str,
        metadata: Mapping[str, Any] | None = None,
        max_payload_bytes: int | None = None,
        cancellation_signal: Any | None = None,
        consent: object | None = None,
        selection_authority: object | None = None,
    ) -> PerceptionEvidence:
        """Collect evidence bound to this service's immutable semantic turn identity."""
        registry = self.perception_registry
        if registry is None:
            raise RuntimeError("perception provider registry is unavailable")
        workspace_id = str(ctx.workspace_id or "").strip()
        session_id = str(ctx.session_id or "").strip()
        request_id = str(ctx.request_id or "").strip()
        # Direct perception helpers retain compatibility for contexts built by
        # older host call sites. Desktop action authority does not use this
        # extension data; its production binder consumes explicit fields only.
        turn_id = str(ctx.turn_id or ctx.extra.get("turn_id") or "").strip()
        generation_id = str(ctx.generation_id or ctx.extra.get("generation_id") or "").strip()
        if not all((workspace_id, session_id, request_id, turn_id, generation_id)):
            raise ValueError("perception requires a fully scoped semantic turn")
        return await registry.collect(
            provider_name,
            PerceptionRequest(
                workspace_id=workspace_id,
                session_id=session_id,
                turn_id=turn_id,
                request_id=request_id,
                generation_id=generation_id,
                interruption_epoch=max(0, int(ctx.interruption_epoch or ctx.extra.get("interruption_epoch", 0) or 0)),
                capability=capability,
                metadata=dict(metadata or {}),
                max_payload_bytes=max_payload_bytes,
                cancellation_signal=cancellation_signal,
                consent=consent,
                selection_authority=selection_authority,
            ),
        )

    async def collect_socket_screenshot(
        self,
        ctx: AgentRequestContext,
        *,
        consent: object,
        cancellation_signal: Any | None = None,
    ) -> PerceptionEvidence:
        return await self._collect_perception(
            ctx,
            provider_name="desktop-screenshot",
            capability="screenshot",
            metadata={"sid": ctx.sid, "_turn_service_grant": _TURN_SERVICE_PERCEPTION_GRANT},
            cancellation_signal=cancellation_signal,
            consent=consent,
        )

    async def perceive_screenshot(self, ctx: AgentRequestContext, *, consent: object, cancellation_signal: Any | None = None) -> PerceptionEvidence:
        return await self._collect_desktop(ctx, "screenshot", consent, cancellation_signal)

    async def perceive_target_window(self, ctx: AgentRequestContext, *, consent: object, cancellation_signal: Any | None = None) -> PerceptionEvidence:
        return await self._collect_desktop(ctx, "target_window", consent, cancellation_signal)

    async def perceive_active_application(self, ctx: AgentRequestContext, *, consent: object, cancellation_signal: Any | None = None) -> PerceptionEvidence:
        return await self._collect_desktop(ctx, "active_application", consent, cancellation_signal)

    async def perceive_selected_file(self, ctx: AgentRequestContext, *, consent: object, cancellation_signal: Any | None = None) -> PerceptionEvidence:
        return await self._collect_desktop(ctx, "selected_file", consent, cancellation_signal)

    async def perceive_clipboard(self, ctx: AgentRequestContext, *, consent: object, cancellation_signal: Any | None = None) -> PerceptionEvidence:
        return await self._collect_desktop(ctx, "clipboard", consent, cancellation_signal)

    async def perceive_ocr(
        self,
        ctx: AgentRequestContext,
        *,
        consent: object,
        source_evidence: PerceptionEvidence,
        cancellation_signal: Any | None = None,
    ) -> PerceptionEvidence:
        return await self._collect_perception(
            ctx,
            provider_name="desktop-ocr",
            capability="ocr",
            metadata={
                "sid": ctx.sid,
                "_turn_service_grant": _TURN_SERVICE_PERCEPTION_GRANT,
                "source_evidence": source_evidence,
            },
            cancellation_signal=cancellation_signal,
            consent=consent,
        )

    async def _collect_desktop(
        self,
        ctx: AgentRequestContext,
        capability: Literal[
            "screenshot", "target_window", "active_application", "selected_file", "clipboard",
        ],
        consent: object,
        cancellation_signal: Any | None,
    ) -> PerceptionEvidence:
        return await self._collect_perception(
            ctx,
            provider_name=f"electron-{capability}",
            capability=capability,
            metadata={"sid": ctx.sid, "_turn_service_grant": _TURN_SERVICE_PERCEPTION_GRANT},
            cancellation_signal=cancellation_signal,
            consent=consent,
            selection_authority=consent if capability in {"target_window", "selected_file"} else None,
        )

    @staticmethod
    def _generation_is_current(ctx: AgentRequestContext, generation: Any) -> bool:
        cancel_signal = getattr(generation, "cancel", None)
        if bool(getattr(generation, "invalidated", False)):
            return False
        if cancel_signal is not None and bool(cancel_signal.is_set()):
            return False
        if str(getattr(generation, "generation_id", "") or "") != str(ctx.generation_id or ""):
            return False
        if int(getattr(generation, "interruption_epoch", 0) or 0) != ctx.interruption_epoch:
            return False
        manager = ctx.generation_mgr
        get_active = getattr(manager, "get", None)
        return not callable(get_active) or get_active(ctx.session_id) is generation

    async def execute(
        self,
        trigger: TurnTrigger | str,
        request: SemanticTurnRequest | Mapping[str, Any],
    ) -> TurnCommit:
        normalized_trigger = self._trigger(trigger)
        ctx = self.build_context(normalized_trigger, request)
        return await self._execute_prepared(normalized_trigger, ctx, apply_bind_context=True)

    async def run(
        self,
        trigger: TurnTrigger | str,
        request: SemanticTurnRequest | Mapping[str, Any],
    ) -> TurnCommit:
        """Compatibility spelling for callers that expose a ``run`` facade."""
        return await self.execute(trigger, request)

    async def execute_context(
        self,
        trigger: TurnTrigger | str,
        ctx: AgentRequestContext,
    ) -> TurnCommit:
        """Execute a context created by HTTP, Socket.IO, voice, or a scheduler.

        Existing runtime dependencies remain attached to ``ctx``. The service
        does not rebuild or re-bind that context unless the caller uses the
        mapping-based ``execute`` adapter.
        """
        normalized_trigger = self._trigger(trigger)
        if not isinstance(ctx, AgentRequestContext):
            raise TypeError("execute_context expects AgentRequestContext")
        self._normalize_context_identity(normalized_trigger, ctx)
        return await self._execute_prepared(normalized_trigger, ctx, apply_bind_context=True)

    async def execute_recovery_context(
        self,
        ctx: AgentRequestContext,
        runner: TurnRunner,
    ) -> TurnCommit:
        """Commit a narrowly scoped recovery attempt through the normal boundary.

        Recovery attempts receive a new request/generation identity while
        retaining the original turn identity. This keeps the failed commit
        immutable and still gives the attempt the same claim, persistence, and
        outbox guarantees as every other semantic turn.
        """
        if not isinstance(ctx, AgentRequestContext):
            raise TypeError("execute_recovery_context expects AgentRequestContext")
        if not callable(runner):
            raise TypeError("execute_recovery_context runner must be callable")
        return await self._execute_prepared(
            "recovery",
            ctx,
            apply_bind_context=True,
            runner=runner,
        )

    async def execute_streaming_context(
        self,
        trigger: TurnTrigger | str,
        ctx: AgentRequestContext,
        stream_adapter: Any,
        generation: Any,
    ) -> TurnCommit:
        """Execute a pre-built context through the pipeline's streaming lane."""
        normalized_trigger = self._trigger(trigger)
        streaming_port = self.ports.run_streaming
        if streaming_port is None:
            raise RuntimeError("streaming turn runner is not configured")
        if not isinstance(ctx, AgentRequestContext):
            raise TypeError("execute_streaming_context expects AgentRequestContext")
        ctx.generation_id = ctx.generation_id or str(
            getattr(generation, "generation_id", "")
            or _optional_text(ctx.extra.get("generation_id"))
            or f"generation:{ctx.turn_id}"
        )
        self._normalize_context_identity(normalized_trigger, ctx)
        terminal_messages: list[dict[str, Any]] = []
        supports_commit_ordering = callable(getattr(stream_adapter, "send_json", None))
        bound_context = ctx

        class _CommitOrderedStreamAdapter:
            async def send_json(self, message: Mapping[str, Any]) -> None:
                event = dict(message)
                if not TurnService._generation_is_current(bound_context, generation):
                    return
                if event.get("type") == "done":
                    terminal_messages[:] = [event]
                    return
                if stream_adapter is not None:
                    await stream_adapter.send_json(event)

        ordered_adapter = _CommitOrderedStreamAdapter()

        def streaming_runner(current: AgentRequestContext) -> AgentPipelineResult | Awaitable[AgentPipelineResult]:
            nonlocal bound_context
            bound_context = current
            adapter = ordered_adapter if supports_commit_ordering else stream_adapter
            return streaming_port(current, adapter, generation)

        replay_delivered = False

        async def deliver_replay(
            _current: AgentRequestContext,
            result: AgentPipelineResult,
        ) -> None:
            nonlocal replay_delivered
            if not self._generation_is_current(_current, generation):
                return
            reply = result.reply
            generation.tokens = [reply] if reply else []
            if result.pet_control is not None:
                generation.pet_control = deepcopy(result.pet_control)
            if stream_adapter is None:
                return
            replay_delivered = True
            if reply:
                await stream_adapter.send_json({
                    "type": "token",
                    "session_id": generation.session_id,
                    "generation_id": generation.generation_id,
                    "content": reply,
                    "replayed": True,
                })
            if result.pet_control is not None:
                await stream_adapter.send_json({
                    "type": "pet_control",
                    "session_id": generation.session_id,
                    "generation_id": generation.generation_id,
                    "pet_control": deepcopy(result.pet_control),
                    "replayed": True,
                })
            await stream_adapter.send_json({
                "type": "done",
                "session_id": generation.session_id,
                "generation_id": generation.generation_id,
                "content": reply,
                "replayed": True,
            })

        commit = await self._execute_prepared(
            normalized_trigger,
            ctx,
            apply_bind_context=True,
            runner=streaming_runner,
            replay_deliverer=deliver_replay,
        )
        if (
            not replay_delivered
            and supports_commit_ordering
            and self._generation_is_current(commit.context, generation)
        ):
            terminal = terminal_messages[-1] if terminal_messages else {
                "type": "done",
                "session_id": getattr(generation, "session_id", ctx.session_id),
                "generation_id": getattr(
                    generation,
                    "generation_id",
                    ctx.extra.get("generation_id"),
                ),
                "content": commit.result.reply,
            }
            await stream_adapter.send_json(terminal)
        return commit

    async def _execute_prepared(
        self,
        normalized_trigger: TurnTrigger,
        ctx: AgentRequestContext,
        *,
        apply_bind_context: bool,
        runner: TurnRunner | None = None,
        replay_deliverer: TurnReplayDeliverer | None = None,
    ) -> TurnCommit:
        release_runtime_context: Callable[[], Any] | None = None
        if apply_bind_context and self.ports.bind_context is not None:
            ctx = await _await_if_needed(self.ports.bind_context(ctx))
            if not isinstance(ctx, AgentRequestContext):
                raise TypeError("turn context binder must return AgentRequestContext")
            release_candidate = ctx.extra.pop("_runtime_context_release", None)
            if callable(release_candidate):
                release_runtime_context = release_candidate
        try:
            return await self._execute_bound_context(
                normalized_trigger,
                ctx,
                runner=runner,
                replay_deliverer=replay_deliverer,
            )
        finally:
            if release_runtime_context is not None:
                await _await_if_needed(release_runtime_context())

    async def _execute_bound_context(
        self,
        normalized_trigger: TurnTrigger,
        ctx: AgentRequestContext,
        *,
        runner: TurnRunner | None,
        replay_deliverer: TurnReplayDeliverer | None,
    ) -> TurnCommit:
        ctx = self._normalize_context_identity(normalized_trigger, ctx)
        key = self.idempotency_key(ctx)
        fingerprint = self.semantic_fingerprint(ctx)
        cached: TurnCommit | None = None
        owns_task = False
        async with self._lock:
            cached = self._commits.get(key)
            if cached is not None:
                if cached.semantic_fingerprint != fingerprint:
                    raise TurnIdentityConflictError(f"semantic turn identity reused with different input: {key}")
                self._commits.move_to_end(key)
                task = None
            else:
                task = self._inflight.get(key)
                if task is None:
                    owns_task = True
                    task = asyncio.create_task(self._execute_once(
                        normalized_trigger,
                        ctx,
                        key,
                        fingerprint,
                        runner,
                        replay_deliverer,
                    ))
                    self._inflight[key] = task
                    self._inflight_fingerprints[key] = fingerprint
                elif self._inflight_fingerprints.get(key) != fingerprint:
                    raise TurnIdentityConflictError(f"in-flight semantic turn identity reused with different input: {key}")
        if cached is not None:
            if self.ports.dispatch is not None:
                await self._dispatch_commit(cached)
            if replay_deliverer is not None:
                await _await_if_needed(replay_deliverer(ctx, cached.result))
            return cached
        if task is None:
            raise RuntimeError("turn execution task was not created")
        try:
            commit = await task
            if not owns_task and replay_deliverer is not None:
                await _await_if_needed(replay_deliverer(ctx, commit.result))
            return commit
        finally:
            async with self._lock:
                if self._inflight.get(key) is task and task.done():
                    self._inflight.pop(key, None)
                    self._inflight_fingerprints.pop(key, None)

    async def _remember(self, commit: TurnCommit) -> None:
        async with self._lock:
            self._commits[commit.idempotency_key] = commit
            self._commits.move_to_end(commit.idempotency_key)
            while len(self._commits) > self.retained_commits:
                self._commits.popitem(last=False)

    async def execute_http(self, request: SemanticTurnRequest | Mapping[str, Any]) -> TurnCommit:
        return await self.execute("http", request)

    async def execute_socket(self, request: SemanticTurnRequest | Mapping[str, Any]) -> TurnCommit:
        return await self.execute("socket", request)

    async def execute_voice(self, request: SemanticTurnRequest | Mapping[str, Any]) -> TurnCommit:
        return await self.execute("voice", request)

    async def execute_scheduler(self, request: SemanticTurnRequest | Mapping[str, Any]) -> TurnCommit:
        return await self.execute("scheduler", request)

    async def execute_heartbeat(self, request: SemanticTurnRequest | Mapping[str, Any]) -> TurnCommit:
        return await self.execute("heartbeat", request)

    def committed(self, idempotency_key: str) -> TurnCommit | None:
        return self._commits.get(idempotency_key)
