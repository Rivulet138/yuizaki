"""Immediate and resumed plan-step execution."""
from __future__ import annotations

from typing import Any, cast

from .context import AgentRequestContext
from .failure_recovery import StepFailure
from .models import StepResultRecord
from .planner import PlanStepUnion, PlanValidationError
from .step_recovery import _PlanCapability


def _project_non_retryable_recovery(failure: StepFailure) -> dict[str, Any]:
    """Expose a closed recovery state without minting authority.

    Permission failures require a fresh user decision in the current runtime;
    they must never be represented as an automatic retry handle.
    """
    status = str(failure.status or "").strip()
    permission_failure = failure.kind == "permission" or status in {
        "permission_required",
        "permission_denied",
    }
    return {
        "available": False,
        "action": "request_permission" if permission_failure else "inspect_failure",
        "failed_step_id": failure.step_id,
        "retryable": False,
        "confirmation_required": permission_failure,
        "reason": status or failure.kind,
    }



class ImmediateStepExecutionMixin:
    async def execute_immediate_steps(
        self,
        ctx: AgentRequestContext,
        steps: list[PlanStepUnion],
        *,
        validation_capability: _PlanCapability | None = None,
    ) -> dict[str, Any]:
        """Execute an immediate plan slice and return a renderer-safe summary.

        Callers must pass the capability minted by :meth:`preflight_plan`.
        Silent mode short-circuits before side effects; if a later step fails,
        successfully created schedules are rolled back through the same ledger.
        """
        if validation_capability is None:
            return {
                "reply": "",
                "tool_calls": [],
                "pet_control": None,
                "step_results": [],
                "execution_summary": self._execution_summary(
                    steps, [], stopped_reason="validated_full_plan_capability_required"
                ),
                "error": "validated_full_plan_capability_required",
            }
        if ctx.autonomy_mode == "silent":
            return {
                "reply": "",
                "tool_calls": [],
                "pet_control": None,
                "step_results": [],
                "execution_summary": self._execution_summary(
                    self._order_steps(steps), [], stopped_reason="silent_autonomy_mode"
                ),
            }
        if not steps:
            return {
                "reply": "",
                "tool_calls": [],
                "pet_control": None,
                "step_results": [],
                "execution_summary": self._execution_summary([], []),
            }

        try:
            # Immediate execution commonly receives the plan's executable
            # subset, whose dependencies may point at an already-completed
            # analysis step omitted from that subset.
            capability = validation_capability
            self._validate_execution_slice(
                ctx,
                steps,
                capability=capability,
            )
        except PlanValidationError as exc:
            return {
                "reply": "",
                "tool_calls": [],
                "pet_control": None,
                "step_results": [],
                "execution_summary": self._execution_summary(
                    steps, [], stopped_reason=f"invalid_plan:{exc}"
                ),
                "error": f"invalid_plan:{exc}",
            }
        ordered_steps = self._order_steps(steps)
        results: list[StepResultRecord] = []
        result_map = self._ledger_results(capability)
        reply = ""
        pet_control: dict[str, Any] | None = None
        generated_tool_calls: list[dict[str, Any]] = []
        stopped_reason: str | None = None
        configured_budget: dict[str, Any] = {
            "max_iterations": sum(
                int(getattr(step, "capability_budget", 0) or 0)
                for step in ordered_steps if step.kind == "agent"
            ),
            "output_tokens": ctx.max_tokens,
            "retry_budget": sum(
                min(int(getattr(step, "retry_budget", 0) or 0), self.max_tool_retries)
                for step in ordered_steps
                if step.kind == "tool" and getattr(step, "retry_owner", "none") == "step_executor"
            ),
            "tool_budget": sum(
                1 if step.kind == "tool" else int(getattr(step, "capability_budget", 0) or 0)
                for step in ordered_steps if step.kind in {"tool", "agent"}
            ),
        }
        consumed_usage: dict[str, Any] = {
            "iterations": 0,
            "output_tokens": 0,
            "retries": 0,
            "tool_calls": 0,
            "attempts": 0,
            "stop_reason": "not_started",
        }

        for index, step in enumerate(ordered_steps):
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

            if step.kind == "analysis":
                result = self._analysis_result(step)
                results.append(result)
                result_map[step.id] = result
                self._record_validated_result(capability, result, step)
                self._emit_finalized_result_trace(ctx, step, result)
                continue

            if step.kind == "join":
                result = self._join_result(step, result_map)
                results.append(result)
                result_map[step.id] = result
                self._record_validated_result(capability, result, step)
                self._emit_finalized_result_trace(ctx, step, result)
                continue

            if step.kind == "schedule":
                result = await self._execute_schedule_step(ctx, step, capability, lease)
                results.append(result)
                result_map[step.id] = result
                self._record_validated_result(capability, result, step)
                self._emit_finalized_result_trace(ctx, step, result)
                if result.status == "error" and not self._has_result_handler(
                    step.id, result, ordered_steps[index + 1:], result_map
                ):
                    stopped_reason = f"unhandled_step_error:{step.id}"
                    break
                continue

            if step.kind == "tool":
                result = await self._execute_tool_step(ctx, step, capability, lease)
                results.append(result)
                result_map[step.id] = result
                self._record_validated_result(capability, result, step)
                self._emit_finalized_result_trace(ctx, step, result)
                consumed_usage["tool_calls"] += 1
                consumed_usage["attempts"] += int(result.retry_count or 0) + 1
                consumed_usage["retries"] += int(result.retry_count or 0)
                if result.status == "unknown_effect":
                    stopped_reason = "unknown_effect"
                    break
                if result.status in {"error", "permission_required", "permission_denied"} and not self._has_result_handler(step.id, result, ordered_steps[index + 1:], result_map):
                    stopped_reason = result.status if result.status.startswith("permission_") else f"unhandled_step_error:{step.id}"
                    break
                continue

            if ctx.tool_registry is None:
                stopped_reason = "tool_registry_not_available"
                break
            if ctx.tool_executor is None:
                stopped_reason = "tool_executor_not_available"
                break
            agent_response, agent_result = await self._execute_agent_step(
                ctx, step, results, capability, lease
            )
            results.append(agent_result)
            result_map[step.id] = agent_result
            self._record_validated_result(capability, agent_result, step)
            self._emit_finalized_result_trace(ctx, step, agent_result)
            reply = str(agent_response.get("reply") or reply)
            pet_control = agent_response.get("pet_control") if isinstance(agent_response.get("pet_control"), dict) else pet_control
            generated_tool_calls.extend([item for item in list(agent_response.get("tool_calls") or []) if isinstance(item, dict)])
            agent_consumed = agent_response.get("consumed_usage")
            if isinstance(agent_consumed, dict):
                for key in ("iterations", "output_tokens", "retries", "tool_calls", "attempts"):
                    value = agent_consumed.get(key)
                    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
                        consumed_usage[key] += value
            if agent_result.status in {"permission_required", "permission_denied", "unknown_effect"}:
                stopped_reason = agent_result.status
                break

        if (
            not reply
            and any(item.kind == "tool" for item in results)
            and not any(item.status.startswith("permission_") for item in results)
        ):
            reply = "已执行工具步骤。"
        response = {
            "reply": reply,
            "tool_calls": [item.to_dict() for item in results if item.kind == "tool"] + generated_tool_calls,
            "pet_control": pet_control,
            "step_results": [item.to_dict() for item in results],
            "execution_summary": self._execution_summary(
                ordered_steps,
                results,
                stopped_reason=stopped_reason,
            ),
            "configured_budget": configured_budget,
            "consumed_usage": {
                **consumed_usage,
                "stop_reason": stopped_reason or "completed",
            },
        }
        if stopped_reason:
            failed_result = next(
                (
                    item for item in reversed(results)
                    if item.status in {"error", "permission_required", "permission_denied", "unknown_effect"}
                ),
                None,
            )
            if failed_result is not None:
                failure = self._failure_for_result(failed_result)
                failure_payload = failure.to_dict()
                failure_payload["completed_steps"] = [
                    item.step_id
                    for item in results
                    if (item.status in self.success_statuses or item.success is True)
                ][:20]
                response["failure"] = failure_payload
                if failed_result.status == "unknown_effect":
                    response["recovery"] = {
                        "available": False,
                        "action": "inspect_effect",
                        "failed_step_id": failure.step_id,
                        "retryable": False,
                        "confirmation_required": True,
                        "reason": "unknown_effect",
                    }
                elif not failure.retryable:
                    response["recovery"] = _project_non_retryable_recovery(failure)
                else:
                    token_ttl_seconds = 900
                    resume_token_value = self.create_resume_token(
                        ctx,
                        steps,
                        failure,
                        ttl_seconds=token_ttl_seconds,
                    )
                    self._resume_capabilities[resume_token_value] = capability
                    self._prune_recovery_state()
                    recovery_handle = self._register_recovery_handle(
                        ctx,
                        steps,
                        failure,
                        resume_token_value,
                        ttl_seconds=token_ttl_seconds,
                        completed_step_ids=failure_payload["completed_steps"],
                    )
                    response["resume_token"] = resume_token_value
                    response["recovery"] = self._decorate_durable_recovery(ctx, steps, failure, {
                        "available": True,
                        "action": "resume_failed_step",
                        "failed_step_id": failure.step_id,
                        "retryable": failure.retryable,
                        "confirmation_required": False,
                        "scope": "turn",
                        "single_use": True,
                        "ttl_seconds": token_ttl_seconds,
                        "handle": recovery_handle,
                    }, recovery_handle)
        return response

    async def resume_immediate_steps(
        self,
        ctx: AgentRequestContext,
        steps: list[PlanStepUnion],
        resume_token: str,
        failed_step_id: str,
        _previous_results: list[StepResultRecord] | None = None,
        *,
        turn_id: str | None = None,
    ) -> dict[str, Any]:
        """Retry a failed step and its downstream closure only."""
        old_capability = self._resume_capabilities.get(resume_token)
        if old_capability is None or resume_token in self._consumed_resume_tokens:
            return {
                "reply": "",
                "tool_calls": [],
                "pet_control": None,
                "step_results": [],
                "execution_summary": self._execution_summary(
                    steps, [], stopped_reason="invalid_resume_capability"
                ),
                "error": "invalid_resume_capability",
            }
        self._decode_capability(ctx, old_capability)
        self.validate_resume_token(
            ctx, steps, resume_token, failed_step_id, turn_id=turn_id
        )
        consumed = self._resume_capabilities.pop(resume_token, None)
        if consumed is None:
            return {
                "reply": "",
                "tool_calls": [],
                "pet_control": None,
                "step_results": [],
                "execution_summary": self._execution_summary(
                    steps, [], stopped_reason="resume_token_already_consumed"
                ),
                "error": "resume_token_already_consumed",
            }
        self._consumed_resume_tokens.add(resume_token)
        self._resume_steps.pop(resume_token, None)
        retry_ids = self.failure_recovery.retry_step_ids(steps, failed_step_id)
        old_results = self._ledger_results(old_capability)
        for step_id, result in old_results.items():
            if result.status == "rolled_back":
                retry_ids.update(self.failure_recovery.retry_step_ids(steps, step_id))
        new_capability = self.preflight_plan(ctx, steps)
        old_attestations = self._validated_results.get(old_capability.payload, {})
        self._validated_results[new_capability.payload] = {
            step_id: attestation
            for step_id, attestation in old_attestations.items()
            if step_id not in retry_ids
        }
        self._capability_states[new_capability.payload] = {
            step.id: ("pending" if step.id in retry_ids else "terminal")
            for step in steps
        }
        retry_steps = cast(
            list[PlanStepUnion],
            [step for step in self._order_steps(steps) if step.id in retry_ids],
        )
        result = await self.execute_immediate_steps(
            ctx,
            retry_steps,
            validation_capability=new_capability,
        )
        merged = self._ledger_results(new_capability)
        ordered_results = [merged[step.id] for step in self._order_steps(steps) if step.id in merged]
        generated_calls = [
            item
            for item in list(result.get("tool_calls") or [])
            if isinstance(item, dict) and not item.get("step_id")
        ]
        result["tool_calls"] = [
            item.to_dict() for item in ordered_results if item.kind == "tool"
        ] + generated_calls
        result["step_results"] = [item.to_dict() for item in ordered_results]
        failure = result.get("failure")
        if isinstance(failure, dict):
            failure["completed_steps"] = [
                item.step_id
                for item in ordered_results
                if item.status in self.success_statuses or item.success is True
            ][:20]
            recovery = result.get("recovery")
            next_token = result.get("resume_token")
            failed_id = str(failure.get("step_id") or "")
            failed_result = merged.get(failed_id)
            if (
                isinstance(next_token, str)
                and isinstance(recovery, dict)
                and recovery.get("available") is True
                and failed_result is not None
            ):
                old_handle = recovery.get("handle")
                self._resume_capabilities.pop(next_token, None)
                self._resume_steps.pop(next_token, None)
                if isinstance(old_handle, str):
                    with self._recovery_handle_lock:
                        self._recovery_handles.pop(old_handle, None)

                # A retry slice may still reference completed upstream steps.
                # Bind the next recovery authority to the full validated graph
                # so every chained resume can preflight dependencies again.
                ttl_seconds = 900
                next_failure = self._failure_for_result(failed_result)
                authoritative_token = self.create_resume_token(
                    ctx,
                    steps,
                    next_failure,
                    turn_id=turn_id,
                    ttl_seconds=ttl_seconds,
                )
                self._resume_capabilities[authoritative_token] = new_capability
                self._prune_recovery_state()
                authoritative_handle = self._register_recovery_handle(
                    ctx,
                    steps,
                    next_failure,
                    authoritative_token,
                    ttl_seconds=ttl_seconds,
                    completed_step_ids=failure["completed_steps"],
                )
                result["resume_token"] = authoritative_token
                recovery["handle"] = authoritative_handle
                recovery["ttl_seconds"] = ttl_seconds
                self._decorate_durable_recovery(
                    ctx,
                    steps,
                    next_failure,
                    recovery,
                    authoritative_handle,
                )
        summary = result.get("execution_summary")
        stopped_reason = summary.get("stopped_reason") if isinstance(summary, dict) else None
        result["execution_summary"] = self._execution_summary(
            self._order_steps(steps), ordered_results, stopped_reason=stopped_reason
        )
        return result
