"""Recovery token and resume-handle lifecycle for step execution."""

from __future__ import annotations

import inspect
import secrets
import sqlite3
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, cast

from .context import AgentPipelineResult, AgentRequestContext
from .failure_recovery import (
    ResumeTokenError,
    StepFailure,
    classify_failure,
    plan_hash,
)
from .models import StepResultRecord
from .planner import AnyPlanStep, PlanStepUnion, PlanValidationError, ToolStep
from .recovery_store import RecoverySerializationError

RecoveryRunner = Callable[[AgentRequestContext], Awaitable[AgentPipelineResult]]
ExecuteRecovery = Callable[[AgentRequestContext, RecoveryRunner], Awaitable[Any]]


@dataclass(frozen=True)
class _PlanCapability:
    payload: str
    seal: str
@dataclass(frozen=True)
class _RecoveryHandle:
    token: str
    context: AgentRequestContext
    steps: tuple[PlanStepUnion, ...]
    failed_step_id: str
    completed_step_ids: tuple[str, ...]
    workspace_id: str
    session_id: str
    turn_id: str
    expires_at: float

class StepRecoveryMixin:
    def create_resume_token(
        self,
        ctx: AgentRequestContext,
        steps: Sequence[AnyPlanStep],
        failure: StepFailure,
        *,
        turn_id: str | None = None,
        ttl_seconds: int = 900,
    ) -> str:
        """Mint a scope-bound, single-use token for the supplied plan slice.

        The token is an in-process capability.  It is retained with the exact
        step slice that created it because chained retries may execute a
        downstream closure while still needing the original graph for proof.
        """
        self._prune_recovery_state()
        token = self.failure_recovery.create_resume_token(
            failure,
            workspace_id=ctx.workspace_id,
            session_id=ctx.session_id,
            turn_id=self._turn_id(ctx, turn_id),
            steps=steps,
            ttl_seconds=ttl_seconds,
        )
        self._resume_steps[token] = tuple(cast(PlanStepUnion, step) for step in steps)
        self._prune_recovery_state()
        return token
    def _prune_recovery_state(self) -> None:
        """Bound in-process recovery authority even when handles are abandoned."""
        now = time.time()
        if self._recovery_store is not None:
            # Durable rows are markers, not authority. Reap expired rows so an
            # abandoned turn cannot grow the SQLite file indefinitely.
            try:
                self._recovery_store.reap_expired(now=now)
            except sqlite3.Error as exc:
                # Housekeeping is best effort and must never block the turn.
                _ = exc
        with self._recovery_handle_lock:
            for handle, record in list(self._recovery_handles.items()):
                if record.expires_at <= now:
                    self._recovery_handles.pop(handle, None)
            while len(self._recovery_handles) > self._MAX_RECOVERY_ENTRIES:
                self._recovery_handles.pop(next(iter(self._recovery_handles)))
        while len(self._resume_steps) > self._MAX_RECOVERY_ENTRIES:
            self._resume_steps.pop(next(iter(self._resume_steps)))
        while len(self._resume_capabilities) > self._MAX_RECOVERY_ENTRIES:
            self._resume_capabilities.pop(next(iter(self._resume_capabilities)))
        if len(self._consumed_resume_tokens) > self._MAX_RECOVERY_ENTRIES * 2:
            self._consumed_resume_tokens.clear()
    def validate_resume_token(
        self,
        ctx: AgentRequestContext,
        steps: Sequence[AnyPlanStep],
        token: str,
        failed_step_id: str,
        *,
        turn_id: str | None = None,
    ) -> dict[str, Any]:
        """Validate a resume token against identity, plan, and failed step."""
        return self.failure_recovery.validate_resume_token(
            token,
            workspace_id=ctx.workspace_id,
            session_id=ctx.session_id,
            turn_id=self._turn_id(ctx, turn_id),
            steps=steps,
            failed_step_id=failed_step_id,
        )
    @staticmethod
    def _failure_for_result(result: StepResultRecord) -> StepFailure:
        status = str(result.status or "error")
        return StepFailure(
            step_id=result.step_id,
            kind=classify_failure(status=status, error=result.error),
            message=str(result.error or status),
            retryable=status not in {"permission_required", "permission_denied", "unknown_effect"},
            status=status,
        )
    def _register_recovery_handle(
        self,
        ctx: AgentRequestContext,
        steps: Sequence[PlanStepUnion],
        failure: StepFailure,
        token: str,
        *,
        ttl_seconds: int,
        completed_step_ids: Sequence[str] = (),
    ) -> str:
        """Register one process-local handle and best-effort durable marker.

        Durable serialization failures are intentionally swallowed here: the
        primary failed turn must remain reportable, while only a fully valid
        read-step marker may be advertised for restart recovery.
        """
        handle = f"rh_{secrets.token_urlsafe(24)}"
        now = time.time()
        failed_step = next((step for step in steps if getattr(step, "id", None) == failure.step_id), None)
        durable_read = isinstance(failed_step, ToolStep) and self._is_durable_read_step(ctx, failed_step)
        if self._recovery_store is not None:
            if isinstance(failed_step, ToolStep):
                try:
                    try:
                        recovery_plan_hash = plan_hash(steps)
                    except (TypeError, ValueError):
                        # The marker is advisory; a legacy/non-JSON plan must
                        # not turn an already failed turn into a second error.
                        recovery_plan_hash = None
                    self._recovery_store.put(
                        handle,
                        failed_step,
                        next_attempt_at=now,
                        expires_at=now + max(1, int(ttl_seconds)),
                        workspace_id=str(ctx.workspace_id or ""),
                        session_id=str(ctx.session_id or ""),
                        turn_id=self._turn_id(ctx),
                        failed_step_id=failure.step_id,
                        plan_hash=recovery_plan_hash,
                        context_snapshot=(
                            self._recovery_context_snapshot(ctx, recovery_id=handle)
                            if durable_read
                            else None
                        ),
                    )
                except (RecoverySerializationError, ValueError, sqlite3.Error) as exc:
                    # Serialization is optional for legacy plans. Keep the
                    # in-process capability authoritative and never advertise
                    # an unsafe step as restart-recoverable.
                    _ = exc
        with self._recovery_handle_lock:
            self._recovery_handles[handle] = _RecoveryHandle(
                token=token,
                context=ctx,
                steps=tuple(steps),
                failed_step_id=failure.step_id,
                completed_step_ids=tuple(dict.fromkeys(
                    str(item).strip()[:120]
                    for item in completed_step_ids
                    if str(item).strip()
                ))[:20],
                workspace_id=str(ctx.workspace_id or ""),
                session_id=str(ctx.session_id or ""),
                turn_id=self._turn_id(ctx),
                expires_at=now + max(1, int(ttl_seconds)),
            )
        self._prune_recovery_state()
        return handle
    def _take_recovery_handle(
        self,
        handle: str,
        *,
        workspace_id: str | None,
        session_id: str,
        turn_id: str,
        failed_step_id: str,
    ) -> _RecoveryHandle | None:
        """Consume a matching local handle while leaving its durable row claimable.

        Scope mismatches and expired handles return ``None`` without revealing
        whether another session owns the handle.  The SQLite marker is kept
        until a fenced attempt finishes so a crash after this consume can be
        recovered by a later process.
        """
        now = time.time()
        with self._recovery_handle_lock:
            record = self._recovery_handles.get(handle)
            if record is None:
                return None
            if record.expires_at <= now:
                self._recovery_handles.pop(handle, None)
                if self._recovery_store is not None:
                    try:
                        self._recovery_store.delete(handle)
                    except sqlite3.Error as exc:
                        _ = exc
                return None
            if (
                record.workspace_id != str(workspace_id or "")
                or record.session_id != session_id
                or record.turn_id != turn_id
                or record.failed_step_id != failed_step_id
            ):
                return None
            self._recovery_handles.pop(handle, None)
            # Keep the durable row until a fenced attempt finishes. A crash
            # after this local consume must remain claimable after lease expiry.
            return record
    @staticmethod
    def _as_pipeline_result(result: Mapping[str, Any]) -> AgentPipelineResult:
        """Convert a step execution into the normal durable turn result type."""
        raw_steps = result.get("step_results")
        step_results = raw_steps if isinstance(raw_steps, list) else []
        statuses = {
            str(item.get("status") or "").strip().lower()
            for item in step_results
            if isinstance(item, Mapping)
        }
        failure = result.get("failure")
        failure_value = dict(failure) if isinstance(failure, Mapping) else None
        recovery = result.get("recovery")
        recovery_value = dict(recovery) if isinstance(recovery, Mapping) else None
        if "unknown_effect" in statuses:
            outcome = "unknown_effect"
        elif result.get("error") or failure_value is not None or "error" in statuses:
            outcome = "failed"
        else:
            outcome = "completed"
        return AgentPipelineResult(
            reply=str(result.get("reply") or ""),
            pet_control=(
                dict(result["pet_control"])
                if isinstance(result.get("pet_control"), Mapping)
                else None
            ),
            tool_calls=[
                dict(item) for item in result.get("tool_calls", [])
                if isinstance(item, Mapping)
            ],
            action_envelope=(
                dict(result["action_envelope"])
                if isinstance(result.get("action_envelope"), Mapping)
                else None
            ),
            failure=failure_value,
            recovery=recovery_value,
            outcome=outcome,
            retryable=bool(recovery_value and recovery_value.get("available") is True),
            configured_budget=dict(result.get("configured_budget") or {}),
            consumed_usage=dict(result.get("consumed_usage") or {}),
        )
    async def _resume_durable_recovery_handle(
        self,
        handle: str,
        *,
        workspace_id: str | None,
        session_id: str,
        turn_id: str,
        failed_step_id: str,
    ) -> dict[str, Any]:
        """Resume one independent read step after a process restart.

        This path intentionally excludes writes, confirmation-gated tools,
        dependent plans, and the old in-memory capability/token graph. The
        fresh runtime context is revalidated by TurnService before execution;
        completion is accepted only with the store's fencing token.
        """
        store = self._recovery_store
        factory = self._recovery_context_factory
        if store is None or not callable(factory):
            return {"ok": False, "error": "recovery_not_available"}
        claim = store.claim_recovery(
            handle,
            self._executor_identity,
            workspace_id=str(workspace_id or ""),
            session_id=session_id,
            turn_id=turn_id,
            failed_step_id=failed_step_id,
        )
        if claim is None:
            persisted = store.get_recovery(handle)
            if persisted is not None and persisted.get("status") == "claimed":
                return {"ok": False, "error": "recovery_in_progress"}
            return {"ok": False, "error": "invalid_or_expired_recovery_handle"}
        record = claim.get("record") if isinstance(claim, Mapping) else None
        step = claim.get("step") if isinstance(claim, Mapping) else None
        fencing_token = str(claim.get("fencing_token") or "") if isinstance(claim, Mapping) else ""
        if not isinstance(record, Mapping) or not isinstance(step, ToolStep) or not fencing_token:
            return {"ok": False, "error": "recovery_record_invalid"}
        snapshot = record.get("context_snapshot")
        if not isinstance(snapshot, Mapping):
            store.finish(
                handle,
                success=False,
                owner=self._executor_identity,
                fencing_token=fencing_token,
                error={"code": "recovery_context_missing"},
            )
            return {"ok": False, "error": "recovery_context_missing"}
        attempt = max(1, int(record.get("attempts") or 1))
        rebuilt = dict(snapshot)
        rebuilt["recovery_id"] = handle
        base_request = str(rebuilt.get("request_id") or f"recovery:{handle}")
        base_generation = str(rebuilt.get("generation_id") or f"generation:{turn_id}")
        rebuilt["request_id"] = f"{base_request}:recovery:{attempt}"[:256]
        rebuilt["generation_id"] = f"{base_generation}:recovery:{attempt}"[:256]
        try:
            context = factory(rebuilt)
            if inspect.isawaitable(context):
                context = await context
        except Exception:  # noqa: BLE001 - runtime availability is reported without details.
            return {"ok": False, "error": "recovery_context_unavailable", "retryable": True}
        if not isinstance(context, AgentRequestContext):
            store.finish(
                handle,
                success=False,
                owner=self._executor_identity,
                fencing_token=fencing_token,
                error={"code": "recovery_context_invalid"},
            )
            return {"ok": False, "error": "recovery_context_invalid"}
        if not self._is_durable_read_step(context, step):
            store.finish(
                handle,
                success=False,
                owner=self._executor_identity,
                fencing_token=fencing_token,
                error={"code": "durable_recovery_not_allowed", "reason": "tool_effect_not_read"},
            )
            return {
                "ok": False,
                "error": "durable_recovery_not_allowed",
                "recovery": {
                    "available": False,
                    "action": "inspect_failure",
                    "failed_step_id": failed_step_id,
                    "retryable": False,
                    "reason": "tool_effect_not_read",
                },
            }
        context.extra["recovery_id"] = handle
        context.extra["recovery_attempt"] = attempt
        context.extra["recovery_source"] = "durable_step_recovery"
        turn_service = getattr(context, "turn_service", None)
        execute_recovery = getattr(turn_service, "execute_recovery_context", None)
        if not callable(execute_recovery):
            return {"ok": False, "error": "recovery_turn_service_unavailable", "retryable": True}

        async def runner(bound_context: AgentRequestContext) -> AgentPipelineResult:
            raw = await self.execute_plan(bound_context, [step])
            return self._as_pipeline_result(raw)

        typed_execute_recovery: ExecuteRecovery = cast(ExecuteRecovery, execute_recovery)
        try:
            commit = await typed_execute_recovery(context, runner)
        except Exception:  # noqa: BLE001 - TurnService persists unknown effect when runner began.
            return {"ok": False, "error": "recovery_resume_failed", "retryable": True}
        result = commit.result
        safe_result = {
            "ok": result.outcome == "completed",
            "outcome": result.outcome,
            "idempotency_key": commit.idempotency_key,
            "recovery_id": handle,
            "attempt": attempt,
        }
        success = result.outcome == "completed"
        finished = store.finish(
            handle,
            success=success,
            owner=self._executor_identity,
            fencing_token=fencing_token,
            result=safe_result if success else None,
            error=None if success else safe_result,
        )
        if not finished:
            return {
                "ok": False,
                "error": "recovery_fencing_lost",
                "recovery_id": handle,
                "attempt": attempt,
            }
        return {
            "ok": success,
            "outcome": result.outcome,
            "recovery_id": handle,
            "attempt": attempt,
            "idempotency_key": commit.idempotency_key,
            "result": {
                "reply": result.reply,
                "tool_calls": result.tool_calls,
                "failure": result.failure,
                "recovery": result.recovery,
            },
        }
    async def resume_recovery_handle(
        self,
        handle: str,
        *,
        workspace_id: str | None,
        session_id: str,
        turn_id: str,
        failed_step_id: str,
    ) -> dict[str, Any]:
        """Consume an opaque handle and resume only its failed-step closure.

        Local handles use the in-memory capability graph.  If that graph is
        absent after a restart, the method falls through to the durable
        read-only path; both paths preserve scope checks and single-use claims.
        """
        self._prune_recovery_state()
        record = self._take_recovery_handle(
            handle,
            workspace_id=workspace_id,
            session_id=session_id,
            turn_id=turn_id,
            failed_step_id=failed_step_id,
        )
        if record is None:
            return await self._resume_durable_recovery_handle(
                handle,
                workspace_id=workspace_id,
                session_id=session_id,
                turn_id=turn_id,
                failed_step_id=failed_step_id,
            )
        try:
            result = await self.resume_immediate_steps(
                record.context,
                list(record.steps),
                record.token,
                record.failed_step_id,
                turn_id=record.turn_id,
            )
        except (PlanValidationError, ResumeTokenError):
            return {"ok": False, "error": "invalid_or_expired_recovery_handle"}
        next_token = result.pop("resume_token", None)
        if result.get("error"):
            result["ok"] = False
            return result
        recovery = result.get("recovery")
        if isinstance(next_token, str) and isinstance(recovery, dict) and recovery.get("available"):
            next_steps = self._resume_steps.get(next_token)
            next_capability = self._resume_capabilities.get(next_token)
            if isinstance(next_capability, _PlanCapability):
                try:
                    self._decode_capability(record.context, next_capability)
                except PlanValidationError:
                    next_capability = None
            next_handle = recovery.get("handle")
            with self._recovery_handle_lock:
                next_record = (
                    self._recovery_handles.get(next_handle)
                    if isinstance(next_handle, str)
                    else None
                )
            if (
                next_steps is None
                or not isinstance(next_capability, _PlanCapability)
                or not isinstance(next_handle, str)
                or next_record is None
                or next_record.token != next_token
                or next_record.steps != next_steps
            ):
                self._resume_capabilities.pop(next_token, None)
                self._resume_steps.pop(next_token, None)
                if isinstance(next_handle, str):
                    with self._recovery_handle_lock:
                        self._recovery_handles.pop(next_handle, None)
                return {
                    "ok": False,
                    "error": "recovery_state_missing",
                    "recovery": {
                        "available": False,
                        "action": "resume_failed_step",
                        "failed_step_id": str(
                            recovery.get("failed_step_id") or record.failed_step_id
                        ),
                        "retryable": False,
                        "reason": "recovery_state_missing",
                    },
                }
            failure_value = result.get("failure")
            current_completed = (
                failure_value.get("completed_steps")
                if isinstance(failure_value, dict)
                else []
            )
            current_completed_ids = (
                tuple(
                    str(item).strip()[:120]
                    for item in current_completed
                    if str(item).strip()
                )
                if isinstance(current_completed, (list, tuple))
                else ()
            )
            merged_completed = tuple(dict.fromkeys((
                *record.completed_step_ids,
                *current_completed_ids,
            )))[:20]
            with self._recovery_handle_lock:
                self._recovery_handles[next_handle] = replace(
                    next_record,
                    completed_step_ids=merged_completed,
                )
            if isinstance(failure_value, dict):
                failure_value["completed_steps"] = list(merged_completed)
        result["ok"] = True
        return result
