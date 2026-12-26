"""Authorized execution of validated agent plan steps."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any, cast

from .context import AgentRequestContext
from .models import StepResultRecord
from .planner import PlanStepUnion, PlanValidationError
from .step_action_execution import StepActionExecutionMixin
from .immediate_step_execution import (
    ImmediateStepExecutionMixin,
    _project_non_retryable_recovery,
)
from .step_recovery import _PlanCapability
from .tool_result import ToolResultEnvelope, is_known_success


@dataclass(frozen=True)
class _PlanExecutionLease:
    capability_payload: str
    capability_nonce: str
    step_id: str
    claim_token: str


@dataclass(frozen=True)
class _LedgerAttestation:
    """Immutable serialized result attestation owned by this executor."""

    payload: str


def _missing_agent_result(name: str) -> dict[str, Any]:
    """Build the stable terminal payload used when an agent dependency is absent."""
    return {
        "reply": "",
        "tool_calls": [],
        "pet_control": None,
        "step_results": [],
        "execution_summary": {
            "status": "failed",
            "total_steps": 0,
            "completed_steps": 0,
            "failed_steps": 1,
            "skipped_steps": 0,
            "pending_steps": [],
            "stopped_reason": name,
        },
        "error": f"{name}_not_available",
    }





class ExecutePlanMixin(ImmediateStepExecutionMixin, StepActionExecutionMixin):



    async def execute_analysis_steps(
        self,
        ctx: AgentRequestContext,
        steps: list[PlanStepUnion],
        *,
        validation_capability: _PlanCapability | None = None,
    ) -> list[StepResultRecord]:
        """Evaluate analysis steps against the already validated plan ledger."""
        capability, _ = self._validate_execution_slice(
            ctx, steps, capability=validation_capability
        )
        if any(step.kind != "analysis" for step in steps):
            raise PlanValidationError("execute_analysis_steps accepts analysis steps only")
        results: list[StepResultRecord] = []
        result_map = self._ledger_results(capability)
        for step in self._order_steps(steps):
            self._claim_step(capability, step.id)
            self._emit_compatibility_trace(ctx, step, capability)
            if not self._condition_matches(step, result_map):
                result = self._skipped_condition_result(step)
            else:
                result = self._analysis_result(step)
            results.append(result)
            result_map[step.id] = result
            self._record_validated_result(capability, result, step)
            self._emit_finalized_result_trace(ctx, step, result)
        return results

    async def execute_schedule_steps(
        self,
        ctx: AgentRequestContext,
        steps: list[PlanStepUnion],
        *,
        validation_capability: _PlanCapability | None = None,
    ) -> list[StepResultRecord]:
        """Create scheduled tasks only after predecessor and condition checks."""
        capability, _ = self._validate_execution_slice(
            ctx, steps, capability=validation_capability
        )
        if any(step.kind != "schedule" for step in steps):
            raise PlanValidationError("execute_schedule_steps accepts schedule steps only")
        results: list[StepResultRecord] = []
        result_map = self._ledger_results(capability)
        if ctx.autonomy_mode == "silent" or not ctx.scheduler:
            return results

        for step in self._order_steps(steps):
            lease = self._claim_step(capability, step.id)
            self._emit_compatibility_trace(ctx, step, capability)
            self._validate_step_unchanged(ctx, step, capability)
            incomplete_predecessors = [
                dep
                for dep in step.depends_on
                if not self._result_is_completed(result_map.get(dep))
            ]
            waived_predecessors = self._matched_failure_sources(step, result_map)
            blocked_predecessors = [
                dep for dep in incomplete_predecessors if dep not in waived_predecessors
            ]
            if (
                step.kind in {"agent", "tool", "schedule"}
                and blocked_predecessors
            ):
                blocked = self._blocked_predecessor_result(step, blocked_predecessors)
                results.append(blocked)
                result_map[step.id] = blocked
                self._record_validated_result(capability, blocked, step)
                self._emit_finalized_result_trace(ctx, step, blocked)
                continue
            if not self._condition_matches(step, result_map):
                skipped = self._skipped_condition_result(step)
                results.append(skipped)
                result_map[step.id] = skipped
                self._record_validated_result(capability, skipped, step)
                self._emit_finalized_result_trace(ctx, step, skipped)
                continue
            result = await self._execute_schedule_step(ctx, step, capability, lease)
            results.append(result)
            result_map[step.id] = result
            self._record_validated_result(capability, result, step)
            self._emit_finalized_result_trace(ctx, step, result)

        return results

    async def execute_tool_steps(
        self,
        ctx: AgentRequestContext,
        steps: list[PlanStepUnion],
        *,
        validation_capability: _PlanCapability | None = None,
    ) -> list[StepResultRecord]:
        """Execute a validated tool-only slice with bounded automatic retries.

        The capability proves the complete plan was checked before this
        compatibility entry point receives its filtered tool view.  A missing
        predecessor proof, permission terminal state, timeout, or unknown
        effect stops the slice before a later tool is invoked.
        """
        capability, _ = self._validate_execution_slice(
            ctx, steps, capability=validation_capability
        )
        if any(step.kind != "tool" for step in steps):
            raise PlanValidationError("execute_tool_steps accepts tool steps only")
        results: list[StepResultRecord] = []
        result_map = self._ledger_results(capability)
        if not steps or not ctx.tool_executor:
            return results

        for step in self._order_steps(steps):
            self._claim_step(capability, step.id)
            self._emit_compatibility_trace(ctx, step, capability)
            self._validate_step_unchanged(ctx, step, capability)
            condition = self._condition_record(step)
            if not self._condition_matches(step, result_map):
                skipped = self._skipped_condition_result(step)
                results.append(skipped)
                result_map[step.id] = skipped
                self._record_validated_result(capability, skipped, step)
                self._emit_finalized_result_trace(ctx, step, skipped)
                continue
            payload = step.payload or {}
            prompt = str(payload.get("prompt") or step.description or "")
            tool_name = getattr(step, "tool_name", None) or payload.get("tool_name")
            args = dict(getattr(step, "arguments", {}) or {})
            if not tool_name:
                tool_name, inferred_args = self._infer_tool_call(prompt)
                if not args:
                    args = inferred_args
            else:
                tool_name = str(tool_name)
            if not tool_name:
                results.append(StepResultRecord(
                    step_id=step.id,
                    title=step.title,
                    kind="tool",
                    status="skipped",
                    description=step.description,
                    depends_on=list(step.depends_on),
                    condition=condition,
                    content=prompt,
                    error="unable to infer tool from prompt",
                    success=False,
                    owner_agent_id=step.owner_agent_id,
                    owner_agent_role=step.owner_agent_role,
                    route_reason=step.route_reason,
                ))
                result_map[step.id] = results[-1]
                self._record_validated_result(capability, results[-1], step)
                self._emit_finalized_result_trace(ctx, step, results[-1])
                continue

            outcome: ToolResultEnvelope | None = None
            retry_count = 0
            retry_budget = self._automatic_tool_retry_budget(
                ctx, tool_name, getattr(step, "retry_budget", 0), getattr(step, "retry_owner", "none")
            )
            timeout_seconds = getattr(step, "timeout_seconds", None)
            run_id = self._tool_run_id(ctx, step, capability, tool_name, args)
            for attempt in range(retry_budget + 1):
                call = ctx.tool_executor.execute(
                    tool_name,
                    args,
                    permission_request_cb=ctx.permission_request_cb,
                    plugin_manager=ctx.plugin_manager,
                    ctx=ctx,
                    request_id=ctx.request_id,
                    run_id=run_id,
                )
                try:
                    outcome = await asyncio.wait_for(call, timeout=timeout_seconds) if timeout_seconds else await call
                except TimeoutError:
                    outcome = ToolResultEnvelope(success=False, content="", source="builtin", tool_name=tool_name, error="tool_timeout")
                    retry_count = attempt
                    break
                retry_count = attempt
                if (
                    outcome.success
                    or self._is_terminal_permission(outcome)
                    or self._is_terminal_tool_outcome(outcome)
                    or attempt >= retry_budget
                ):
                    break
            safe_args = (
                outcome.permission_receipt.parameters
                if outcome is not None and outcome.permission_receipt is not None
                else args
            )
            if outcome is None:
                outcome = ToolResultEnvelope(
                    success=False,
                    content="",
                    source="builtin",
                    tool_name=tool_name,
                    error="tool_executor_returned_none",
                )
            results.append(StepResultRecord(
                step_id=step.id,
                title=step.title,
                kind="tool",
                status=self._outcome_status(outcome),
                description=step.description,
                depends_on=list(step.depends_on),
                condition=condition,
                tool=tool_name,
                args=safe_args,
                # Keep the compatibility execution path aligned with the
                # typed path: an unknown effect is never a successful step.
                success=is_known_success(outcome),
                content=outcome.content,
                error=outcome.error,
                retry_count=retry_count,
                owner_agent_id=step.owner_agent_id,
                owner_agent_role=step.owner_agent_role,
                route_reason=step.route_reason,
                capability_id=tool_name,
                capability_type="tool",
                capability_kind=f"{outcome.source}-tool",
                permission_receipt=outcome.permission_receipt,
            ))
            result_map[step.id] = results[-1]
            self._record_validated_result(capability, results[-1], step)
            self._emit_finalized_result_trace(ctx, step, results[-1])

            if results[-1].success is not True:
                break

        return results

    async def execute_agent_steps(
        self,
        ctx: AgentRequestContext,
        steps: list[PlanStepUnion],
        tool_results: list[StepResultRecord] | None = None,
        *,
        validation_capability: _PlanCapability | None = None,
    ) -> dict[str, Any]:
        """Run the agent step after consuming validated tool results."""
        capability, _ = self._validate_execution_slice(
            ctx, steps, capability=validation_capability
        )
        if any(step.kind != "agent" for step in steps):
            raise PlanValidationError("execute_agent_steps accepts agent steps only")
        if not steps:
            return {
                "reply": "",
                "tool_calls": [],
                "pet_control": None,
                "step_results": [],
                "execution_summary": self._execution_summary([], []),
            }

        if ctx.tool_registry is None:
            return _missing_agent_result("tool_registry")
        if ctx.tool_executor is None:
            return _missing_agent_result("tool_executor")
        ledger_results = list(self._ledger_results(capability).values())
        validated_tool_results = [item for item in ledger_results if item.kind == "tool"]
        if ctx.autonomy_mode == "silent":
            return {
                "reply": "",
                "tool_calls": [item.to_dict() for item in validated_tool_results],
                "pet_control": None,
                "step_results": [item.to_dict() for item in validated_tool_results],
                "execution_summary": self._execution_summary(self._order_steps(steps), validated_tool_results, stopped_reason="silent_autonomy_mode"),
            }

        agent_step = self._order_steps(steps)[-1]
        lease = self._claim_step(capability, agent_step.id)
        self._emit_compatibility_trace(ctx, agent_step, capability)
        self._validate_step_unchanged(ctx, agent_step, capability)
        result, agent_result = await self._execute_agent_step(
            ctx, agent_step, ledger_results, capability, lease
        )
        self._record_validated_result(capability, agent_result, agent_step)
        self._emit_finalized_result_trace(ctx, agent_step, agent_result)
        merged_tool_calls = [item.to_dict() for item in validated_tool_results] + list(result.get("tool_calls") or [])
        result["tool_calls"] = merged_tool_calls
        result["step_results"] = [item.to_dict() for item in [*validated_tool_results, agent_result]]
        return result

    async def execute_plan(
        self,
        ctx: AgentRequestContext,
        steps: list[PlanStepUnion],
    ) -> dict[str, Any]:
        """Validate, execute, and compensate one complete typed plan.

        Validation happens before any tool call.  If execution stops after a
        schedule was created, the ledger is used to drive deterministic
        compensation before the terminal result is returned.
        """
        try:
            capability = self.preflight_plan(ctx, steps)
        except PlanValidationError as exc:
            reason = f"invalid_plan:{exc}"
            return {
                "reply": "",
                "tool_calls": [],
                "pet_control": None,
                "step_results": [],
                "execution_summary": self._execution_summary(
                    steps, [], stopped_reason=reason
                ),
                "error": reason,
            }
        ordered_steps = cast(list[PlanStepUnion], self._order_steps(steps))
        result = await self.execute_immediate_steps(
            ctx, ordered_steps, validation_capability=capability
        )
        summary = result.get("execution_summary")
        stopped_reason = summary.get("stopped_reason") if isinstance(summary, dict) else None
        if stopped_reason:
            created_schedules = [
                item
                for item in self._ledger_results(capability).values()
                if item.kind == "schedule" and item.status == "created" and item.success is True
            ]
            if created_schedules:
                rollback_results = await self.rollback_schedule_results(
                    ctx,
                    created_schedules,
                    validation_capability=capability,
                )
                serialized_rollbacks = [item.to_dict() for item in rollback_results]
                result["rollback_results"] = serialized_rollbacks
                final_ledger = self._ledger_results(capability)
                final_results = [
                    final_ledger[step.id]
                    for step in ordered_steps
                    if step.id in final_ledger
                ]
                result["step_results"] = [item.to_dict() for item in final_results]
                result["execution_summary"] = self._execution_summary(
                    ordered_steps, final_results, stopped_reason=stopped_reason
                )
        return result
