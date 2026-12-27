"""Run a semantic turn under durable claim and commit authority."""

from __future__ import annotations

import asyncio
import inspect
import logging
import uuid
from collections.abc import Mapping
from copy import deepcopy
from typing import Any

from .context import AgentPipelineResult, AgentRequestContext, TerminalTurnOutcome
from .turn_contracts import (
    TurnClaimLostError,
    TurnCommit,
    TurnIdentityConflictError,
    TurnPorts,
    TurnReplayDeliverer,
    TurnRunner,
    TurnTrigger,
)

logger = logging.getLogger(f"{__package__}.turn_service")


async def _await_if_needed(value: Any) -> Any:
    return await value if inspect.isawaitable(value) else value


async def _await_durable(value: Any) -> tuple[Any, bool]:
    """Finish a durable write even when the caller cancellation races it."""
    if not inspect.isawaitable(value):
        return value, False
    task = asyncio.ensure_future(value)
    cancelled = False
    try:
        return await asyncio.shield(task), False
    except asyncio.CancelledError:
        cancelled = True
        outcome = await asyncio.gather(task, return_exceptions=True)
        result = outcome[0]
        if isinstance(result, BaseException):
            raise result
        return result, cancelled


class TurnPersistenceMixin:
    """Durable replay, claim fencing, finalization, and commit delivery."""

    ports: TurnPorts
    claim_lease_seconds: float
    claim_wait_seconds: float

    async def _execute_once(
        self,
        trigger: TurnTrigger,
        ctx: AgentRequestContext,
        key: str,
        fingerprint: str,
        runner: TurnRunner | None,
        replay_deliverer: TurnReplayDeliverer | None,
    ) -> TurnCommit:
        stored = await self._load_persisted(trigger, ctx, key, fingerprint)
        if stored is not None:
            if self.ports.dispatch is not None:
                await self._dispatch_commit(stored)
            if replay_deliverer is not None:
                await _await_if_needed(replay_deliverer(ctx, stored.result))
            await self._remember(stored)
            return stored

        claim_owner: str | None = None
        claim_fencing_token: int | None = None
        renew_task: asyncio.Task[None] | None = None
        claim_lost = asyncio.Event()
        try:
            claim_owner, claim_fencing_token, stored = await self._claim_or_load(
                trigger,
                ctx,
                key,
                fingerprint,
            )
            if stored is not None:
                if self.ports.dispatch is not None:
                    await self._dispatch_commit(stored)
                if replay_deliverer is not None:
                    await _await_if_needed(replay_deliverer(ctx, stored.result))
                await self._remember(stored)
                return stored
            if claim_owner is not None and self.ports.renew_claim is not None:
                renew_task = asyncio.create_task(
                    self._renew_claim_loop(
                        key,
                        claim_owner,
                        claim_fencing_token,
                        claim_lost,
                    ),
                    name=f"turn-claim-renew:{key[-12:]}",
                )

            run_task = asyncio.create_task(
                _await_if_needed((runner or self.ports.run)(ctx)),
                name=f"turn-run:{key[-12:]}",
            )
            lost_task: asyncio.Task[bool] | None = None
            try:
                if renew_task is None:
                    result = await run_task
                else:
                    lost_task = asyncio.create_task(
                        claim_lost.wait(),
                        name=f"turn-claim-lost:{key[-12:]}",
                    )
                    done, _pending = await asyncio.wait(
                        {run_task, lost_task},
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if lost_task in done and claim_lost.is_set():
                        run_task.cancel()
                        await asyncio.gather(run_task, return_exceptions=True)
                        raise TurnClaimLostError(
                            f"semantic turn claim was lost before commit: {key}"
                        )
                    result = await run_task
            except asyncio.CancelledError:
                run_task.cancel()
                await asyncio.gather(run_task, return_exceptions=True)
                outcome: TerminalTurnOutcome = (
                    "cancelled" if run_task.cancelled() else "unknown_effect"
                )
                result = AgentPipelineResult(
                    reply="",
                    outcome=outcome,
                    retryable=False,
                    configured_budget=self._configured_budget(ctx),
                )
            except TurnClaimLostError:
                raise
            except Exception as exc:  # noqa: BLE001 - an effect may already have escaped the runner.
                result = AgentPipelineResult(
                    reply="",
                    outcome="unknown_effect",
                    retryable=False,
                    failure={
                        "kind": "turn_runner_exception",
                        "exception_type": type(exc).__name__[:120],
                        "message": "turn runner failed after execution began; external effect is unknown",
                    },
                    configured_budget=self._configured_budget(ctx),
                )
            finally:
                # The caller can be cancelled while asyncio.wait() is still
                # waiting. Always reap the auxiliary Event.wait task so it
                # cannot outlive the turn and trigger a destroyed-pending
                # warning during a renderer refresh or backend shutdown.
                if lost_task is not None:
                    if not lost_task.done():
                        lost_task.cancel()
                    await asyncio.gather(lost_task, return_exceptions=True)
            if not isinstance(result, AgentPipelineResult):
                raise TypeError("turn runner must return AgentPipelineResult")
            current_task = asyncio.current_task()
            if (
                result.outcome == "completed"
                and current_task is not None
                and current_task.cancelling()
            ):
                result = AgentPipelineResult(
                    reply="",
                    outcome="unknown_effect",
                    retryable=False,
                    configured_budget=(
                        result.configured_budget or self._configured_budget(ctx)
                    ),
                    consumed_usage=result.consumed_usage,
                )
            if not result.configured_budget:
                result.configured_budget = self._configured_budget(ctx)
            if claim_lost.is_set():
                raise TurnClaimLostError(
                    f"semantic turn claim was lost before finalization: {key}"
                )
            if self.ports.finalize is not None:
                try:
                    result = await _await_if_needed(self.ports.finalize(ctx, result))
                except asyncio.CancelledError:
                    result = AgentPipelineResult(
                        reply="",
                        outcome="unknown_effect",
                        retryable=False,
                        configured_budget=self._configured_budget(ctx),
                        consumed_usage=result.consumed_usage,
                    )
                except TurnClaimLostError:
                    raise
                except Exception as exc:  # noqa: BLE001 - finalization may observe an unknown external effect.
                    result = AgentPipelineResult(
                        reply="",
                        outcome="unknown_effect",
                        retryable=False,
                        failure={
                            "kind": "turn_finalizer_exception",
                            "exception_type": type(exc).__name__[:120],
                            "message": "turn finalization failed; external effect is unknown",
                        },
                        configured_budget=self._configured_budget(ctx),
                        consumed_usage=result.consumed_usage,
                    )
                if not isinstance(result, AgentPipelineResult):
                    raise TypeError("turn finalizer must return AgentPipelineResult")
                if not result.configured_budget:
                    result.configured_budget = self._configured_budget(ctx)
            if claim_lost.is_set():
                raise TurnClaimLostError(
                    f"semantic turn claim was lost before persistence: {key}"
                )
            commit = TurnCommit(
                idempotency_key=key,
                semantic_fingerprint=fingerprint,
                trigger=trigger,
                context=ctx,
                result=result,
                claim_owner=claim_owner,
                claim_fencing_token=claim_fencing_token,
            )
            if self.ports.persist is not None:
                commit.persistence_result, _persist_was_cancelled = await _await_durable(
                    self.ports.persist(commit)
                )
                commit.persisted = True
                authority = await self._load_persisted(trigger, ctx, key, fingerprint)
                if authority is not None:
                    commit.result = authority.result
            if self.ports.dispatch is not None:
                await self._dispatch_commit(commit)
            await self._remember(commit)
            return commit
        finally:
            if renew_task is not None:
                renew_task.cancel()
                await asyncio.gather(renew_task, return_exceptions=True)
            if (
                claim_owner is not None
                and claim_fencing_token is not None
                and self.ports.release_claim is not None
            ):
                await _await_if_needed(
                    self.ports.release_claim(key, claim_owner, claim_fencing_token)
                )

    async def _dispatch_commit(self, commit: TurnCommit) -> None:
        """Deliver a committed turn without masking durable authority.

        The outbox is the retry boundary for projections.  Once persistence
        succeeds, a projection timeout or provider error must not make the
        semantic turn look uncommitted to its caller, otherwise a client retry
        can repeat model/tool work.  Keep the exception type only as a bounded
        diagnostic and let the worker retry the pending outbox row.
        """
        if self.ports.dispatch is None:
            return
        try:
            await _await_if_needed(self.ports.dispatch(commit))
        except asyncio.CancelledError:
            commit.projection_pending = True
            commit.projection_error = "cancelled"
        except Exception as exc:  # noqa: BLE001 - durable commit already exists.
            commit.projection_pending = True
            commit.projection_error = type(exc).__name__[:120]
            logger.warning(
                "Turn projection pending after durable commit key=%s error=%s",
                commit.idempotency_key,
                commit.projection_error,
            )

    async def _load_persisted(
        self,
        trigger: TurnTrigger,
        ctx: AgentRequestContext,
        key: str,
        fingerprint: str,
    ) -> TurnCommit | None:
        if self.ports.load is None:
            return None
        stored = await _await_if_needed(self.ports.load(key))
        if stored is None:
            return None
        stored_fingerprint = str(stored.get("semantic_fingerprint") or "")
        if stored_fingerprint != fingerprint:
            raise TurnIdentityConflictError(
                f"semantic turn identity reused with different input: {key}"
            )
        raw_result = stored.get("result")
        if not isinstance(raw_result, Mapping):
            raise TypeError("durable turn loader returned an invalid result")
        tool_calls = raw_result.get("tool_calls")
        pet_control = raw_result.get("pet_control")
        action_envelope = raw_result.get("action_envelope")
        failure = raw_result.get("failure")
        recovery = raw_result.get("recovery")
        if not isinstance(tool_calls, list) or not all(isinstance(item, dict) for item in tool_calls):
            raise TypeError("durable turn loader returned invalid tool calls")
        if pet_control is not None and not isinstance(pet_control, dict):
            raise TypeError("durable turn loader returned invalid pet control")
        if action_envelope is not None and not isinstance(action_envelope, dict):
            raise TypeError("durable turn loader returned invalid action envelope")
        if failure is not None and not isinstance(failure, dict):
            raise TypeError("durable turn loader returned invalid failure descriptor")
        if recovery is not None and not isinstance(recovery, dict):
            raise TypeError("durable turn loader returned invalid recovery descriptor")
        return TurnCommit(
            idempotency_key=key,
            semantic_fingerprint=fingerprint,
            trigger=trigger,
            context=ctx,
            result=AgentPipelineResult(
                reply=str(raw_result.get("reply") or ""),
                pet_control=deepcopy(pet_control),
                tool_calls=deepcopy(tool_calls),
                action_envelope=deepcopy(action_envelope),
                failure=deepcopy(failure),
                recovery=deepcopy(recovery),
                outcome=self._stored_outcome(raw_result.get("outcome")),
                retryable=bool(raw_result.get("retryable", False)),
                configured_budget=deepcopy(raw_result.get("configured_budget") or {}),
                consumed_usage=deepcopy(raw_result.get("consumed_usage") or {}),
            ),
            persisted=True,
            persistence_result={
                "stored": True,
                "replayed": True,
                "idempotency_key": key,
            },
            replayed=True,
        )

    @staticmethod
    def _configured_budget(ctx: AgentRequestContext) -> dict[str, Any]:
        budget = dict(ctx.extra.get("configured_budget") or {})
        budget.setdefault("output_tokens", max(0, int(ctx.max_tokens)))
        for name in ("max_iterations", "retry_limit", "tool_budget"):
            value = ctx.extra.get(name)
            if value is not None:
                budget.setdefault(name, value)
        return budget

    @staticmethod
    def _stored_outcome(value: Any) -> TerminalTurnOutcome:
        normalized = str(value or "completed")
        if normalized in {"completed", "cancelled", "failed", "unknown_effect"}:
            return normalized  # type: ignore[return-value]
        raise TypeError("durable turn loader returned an invalid terminal outcome")

    async def _claim_or_load(
        self,
        trigger: TurnTrigger,
        ctx: AgentRequestContext,
        key: str,
        fingerprint: str,
    ) -> tuple[str | None, int | None, TurnCommit | None]:
        if self.ports.claim is None:
            return None, None, None
        owner_id = f"claim:{uuid.uuid4().hex}"
        deadline = asyncio.get_running_loop().time() + self.claim_wait_seconds
        while True:
            outcome = await _await_if_needed(
                self.ports.claim(key, fingerprint, owner_id, self.claim_lease_seconds)
            )
            status = str(outcome.get("status") or "")
            if status == "claimed":
                fencing_token = int(outcome.get("fencing_token") or 0)
                if fencing_token <= 0:
                    raise RuntimeError("turn authority returned an invalid fencing token")
                return owner_id, fencing_token, None
            if status == "conflict":
                raise TurnIdentityConflictError(
                    f"semantic turn identity reused with different input: {key}"
                )
            if status not in {"busy", "committed"}:
                raise RuntimeError(f"turn authority returned invalid claim status: {status or '<empty>'}")
            stored = await self._load_persisted(trigger, ctx, key, fingerprint)
            if stored is not None:
                return None, None, stored
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                raise TimeoutError("semantic turn is still executing in another process")
            retry_after = max(0.01, float(outcome.get("retry_after") or 0.05))
            await asyncio.sleep(min(0.1, retry_after, remaining))

    async def _renew_claim_loop(
        self,
        key: str,
        owner_id: str,
        fencing_token: int | None,
        claim_lost: asyncio.Event,
    ) -> None:
        if fencing_token is None:
            claim_lost.set()
            return
        interval = max(0.05, self.claim_lease_seconds / 3.0)
        while True:
            await asyncio.sleep(interval)
            if self.ports.renew_claim is None:
                return
            try:
                renewed = await _await_if_needed(
                    self.ports.renew_claim(
                        key,
                        owner_id,
                        fencing_token,
                        self.claim_lease_seconds,
                    )
                )
            except Exception:
                claim_lost.set()
                raise
            if not renewed:
                claim_lost.set()
                return
