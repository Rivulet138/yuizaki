"""Pure validation for typed agent execution plans."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .plan_json import PlanValidationError, canonical_json_bytes

if TYPE_CHECKING:
    from .plan_schema import AnyPlanStep


def _validate_predicate(
    value: Any,
    *,
    path: str = "predicate",
    known_step_ids: set[str] | None = None,
    allow_implicit_source: bool = False,
) -> None:
    from .plan_schema import PREDICATE_OPERATORS, PredicateNode

    if value is None:
        return
    if isinstance(value, PredicateNode):
        op = value.op
        source = value.source_step_id
        values = value.values
        children = value.children
    elif isinstance(value, Mapping):
        allowed = {"op", "source_step_id", "values", "children"}
        unknown = set(value) - allowed
        if unknown:
            raise PlanValidationError(f"{path} contains unsupported fields: {sorted(unknown)}")
        op = value.get("op")
        source = value.get("source_step_id")
        values = value.get("values", [])
        children = value.get("children", [])
    else:
        raise PlanValidationError(f"{path} must be a predicate object")
    if op not in PREDICATE_OPERATORS:
        raise PlanValidationError(f"{path}.op is not allow-listed: {op!r}")
    if source is not None and not isinstance(source, str):
        raise PlanValidationError(f"{path}.source_step_id must be a string")
    if not isinstance(values, list) or any(not isinstance(item, str) for item in values):
        raise PlanValidationError(f"{path}.values must be a list of strings")
    if op in {"all", "any", "none"}:
        if source is not None or values:
            raise PlanValidationError(f"{path} combinators cannot contain source_step_id or values")
        if not isinstance(children, list) or not children:
            raise PlanValidationError(f"{path}.children must be a non-empty list")
    else:
        if children:
            raise PlanValidationError(f"{path} leaf predicates cannot contain children")
        if not source and not allow_implicit_source:
            raise PlanValidationError(f"{path}.source_step_id is required")
        if not values:
            raise PlanValidationError(f"{path}.values must be non-empty")
        if source and known_step_ids is not None and source not in known_step_ids:
            raise PlanValidationError(f"{path} references unknown step {source}")
    for index, child in enumerate(children):
        _validate_predicate(
            child,
            path=f"{path}.children[{index}]",
            known_step_ids=known_step_ids,
            allow_implicit_source=allow_implicit_source,
        )


def validate_plan(
    steps: Sequence[AnyPlanStep],
    *,
    max_steps: int = 32,
    max_retry_budget: int = 8,
    max_timeout_seconds: int = 900,
    max_analysis_input_chars: int = 262144,
    max_analysis_output_chars: int = 65536,
    max_agent_tokens: int = 65536,
    max_agent_capability_budget: int = 128,
    max_schedule_seconds: int = 31536000,
    max_join_chars: int = 131072,
    allow_external_dependencies: bool = False,
) -> None:
    """Validate schema, dependencies, predicates and execution budgets.

    This function is intentionally deterministic and side-effect free. It is
    the single gate used before execution; no expression is evaluated.
    """
    from .plan_schema import (
        RETRY_OWNERS,
        AgentStep,
        AnalysisStep,
        JoinStep,
        PlanStep,
        ScheduleStep,
        ToolStep,
        _TypedStepBase,
    )
    if not isinstance(steps, list):
        raise PlanValidationError("plan.steps must be a list")
    if len(steps) > max_steps:
        raise PlanValidationError(f"plan exceeds step budget ({len(steps)} > {max_steps})")
    ids: set[str] = set()
    step_map: dict[str, AnyPlanStep] = {}
    total_retries = 0
    total_timeout = 0
    total_analysis_input = 0
    total_analysis_output = 0
    total_agent_tokens = 0
    total_agent_capabilities = 0
    total_schedule_seconds = 0
    total_join_chars = 0
    for index, step in enumerate(steps):
        if not isinstance(step, (PlanStep, _TypedStepBase)):
            raise PlanValidationError(f"steps[{index}] is not a plan step")
        if step.kind not in {"analysis", "agent", "tool", "schedule", "join"}:
            raise PlanValidationError(f"steps[{index}].kind is unsupported: {step.kind!r}")
        expected_variant = {
            "analysis": AnalysisStep,
            "agent": AgentStep,
            "tool": ToolStep,
            "schedule": ScheduleStep,
            "join": JoinStep,
        }[step.kind]
        if isinstance(step, _TypedStepBase) and type(step) is not expected_variant:
            raise PlanValidationError(
                f"steps[{index}] concrete type does not match kind {step.kind!r}"
            )
        canonical_json_bytes(step.to_dict(), path=f"steps[{index}]")
        if not step.id or step.id in ids:
            raise PlanValidationError(f"steps[{index}].id must be unique and non-empty")
        ids.add(step.id)
        step_map[step.id] = step
        if any(not isinstance(dep, str) or not dep for dep in step.depends_on):
            raise PlanValidationError(f"steps[{index}].depends_on contains an invalid id")
        tool_name = getattr(step, "tool_name", None)
        retry_owner = getattr(step, "retry_owner", None)
        timeout_seconds = getattr(step, "timeout_seconds", None)
        idempotency_key = getattr(step, "idempotency_key", None)
        retry_budget = getattr(step, "retry_budget", 0)
        if step.kind == "tool":
            if tool_name is not None and (
                not isinstance(tool_name, str) or not tool_name.strip()
            ):
                raise PlanValidationError(
                    f"steps[{index}].tool_name must be a non-empty string"
                )
            if not isinstance(getattr(step, "arguments", None), dict):
                raise PlanValidationError(f"steps[{index}].arguments must be an object")
            if type(retry_budget) is not int or retry_budget < 0:
                raise PlanValidationError(
                    f"steps[{index}].retry_budget must be a non-negative integer"
                )
            valid_timeout = (
                (type(timeout_seconds) is int and timeout_seconds > 0)
                or (
                    type(timeout_seconds) is float
                    and math.isfinite(timeout_seconds)
                    and timeout_seconds > 0
                )
            )
            if timeout_seconds is not None and not valid_timeout:
                raise PlanValidationError(
                    f"steps[{index}].timeout_seconds must be a finite positive number"
                )
        if step.kind == "tool" and step.plan_version >= 2:
            if not getattr(step, "tool_name", None):
                raise PlanValidationError(f"steps[{index}].tool_name is required for typed tool steps")
            if timeout_seconds is None:
                raise PlanValidationError(
                    f"steps[{index}].timeout_seconds is required for typed tool steps"
                )
            if not isinstance(retry_owner, str) or not retry_owner.strip():
                raise PlanValidationError(f"steps[{index}].retry_owner is required")
            if retry_owner not in RETRY_OWNERS:
                raise PlanValidationError(f"steps[{index}].retry_owner is unsupported: {retry_owner!r}")
            if not isinstance(idempotency_key, str) or not idempotency_key.strip():
                raise PlanValidationError(
                    f"steps[{index}].idempotency_key must be a non-empty string"
                )
            if step.success_criteria is None:
                raise PlanValidationError(f"steps[{index}].success_criteria is required")
        if isinstance(step, AnalysisStep):
            if not isinstance(step.max_input_chars, int) or isinstance(step.max_input_chars, bool) or step.max_input_chars <= 0:
                raise PlanValidationError(f"steps[{index}].max_input_chars must be a positive integer")
            if not isinstance(step.max_output_chars, int) or isinstance(step.max_output_chars, bool) or step.max_output_chars <= 0:
                raise PlanValidationError(f"steps[{index}].max_output_chars must be a positive integer")
            total_analysis_input += step.max_input_chars
            total_analysis_output += step.max_output_chars
        if isinstance(step, AgentStep):
            if step.model is not None and (not isinstance(step.model, str) or not step.model.strip()):
                raise PlanValidationError(f"steps[{index}].model must be a non-empty string")
            if not isinstance(step.max_tokens, int) or isinstance(step.max_tokens, bool) or step.max_tokens <= 0:
                raise PlanValidationError(f"steps[{index}].max_tokens must be a positive integer")
            if not isinstance(step.capability_budget, int) or isinstance(step.capability_budget, bool) or step.capability_budget <= 0:
                raise PlanValidationError(f"steps[{index}].capability_budget must be a positive integer")
            total_agent_tokens += step.max_tokens
            total_agent_capabilities += step.capability_budget
        if isinstance(step, ScheduleStep):
            if step.schedule_mode not in {"once", "interval"}:
                raise PlanValidationError(f"steps[{index}].schedule_mode is unsupported: {step.schedule_mode!r}")
            if not isinstance(step.prompt, str):
                raise PlanValidationError(f"steps[{index}].prompt must be a string")
            if not isinstance(step.run_after_seconds, int) or isinstance(step.run_after_seconds, bool) or step.run_after_seconds < 0:
                raise PlanValidationError(f"steps[{index}].run_after_seconds must be a non-negative integer")
            if not isinstance(step.interval_seconds, int) or isinstance(step.interval_seconds, bool) or step.interval_seconds <= 0:
                raise PlanValidationError(f"steps[{index}].interval_seconds must be a positive integer")
            try:
                if step.timezone != "UTC":
                    ZoneInfo(step.timezone)
            except (TypeError, ZoneInfoNotFoundError) as exc:
                raise PlanValidationError(f"steps[{index}].timezone is invalid: {step.timezone!r}") from exc
            if not isinstance(step.cancellation_key, str) or not step.cancellation_key.strip():
                raise PlanValidationError(f"steps[{index}].cancellation_key is required")
            total_schedule_seconds += (
                step.run_after_seconds if step.schedule_mode == "once" else step.interval_seconds
            )
        if isinstance(step, JoinStep):
            if step.merge_policy not in {"any_success", "all_success"}:
                raise PlanValidationError(f"steps[{index}].merge_policy is unsupported: {step.merge_policy!r}")
            if not isinstance(step.max_merged_chars, int) or isinstance(step.max_merged_chars, bool) or step.max_merged_chars <= 0:
                raise PlanValidationError(f"steps[{index}].max_merged_chars must be a positive integer")
            total_join_chars += step.max_merged_chars
        if step.kind == "tool":
            total_retries += retry_budget
            total_timeout += timeout_seconds or 0
    for step in steps:
        _validate_predicate(
            step.success_criteria,
            path=f"step {step.id}.success_criteria",
            known_step_ids={step.id},
            allow_implicit_source=True,
        )
        for dep in step.depends_on:
            if dep not in step_map and not allow_external_dependencies:
                raise PlanValidationError(f"step {step.id} depends on unknown step {dep}")
        if step.condition is not None:
            if step.condition.mode not in {"continue_if", "skip_if"}:
                raise PlanValidationError(f"step {step.id} has unsupported condition mode")
            predicate = step.condition.to_predicate()
            if predicate is None:
                raise PlanValidationError(f"step {step.id} condition has no predicate")
            _validate_predicate(
                predicate,
                path=f"step {step.id}.condition.predicate",
                known_step_ids=ids,
            )

    visiting: set[str] = set()
    visited: set[str] = set()

    def visit(step_id: str) -> None:
        if step_id not in step_map:
            return
        if step_id in visiting:
            raise PlanValidationError(f"dependency cycle detected at {step_id}")
        if step_id in visited:
            return
        visiting.add(step_id)
        for dependency in step_map[step_id].depends_on:
            visit(dependency)
        visiting.remove(step_id)
        visited.add(step_id)

    for step_id in step_map:
        visit(step_id)
    if total_retries > max_retry_budget:
        raise PlanValidationError(f"plan exceeds retry budget ({total_retries} > {max_retry_budget})")
    if total_timeout > max_timeout_seconds:
        raise PlanValidationError(f"plan exceeds timeout budget ({total_timeout} > {max_timeout_seconds})")
    if total_analysis_input > max_analysis_input_chars:
        raise PlanValidationError(
            f"plan exceeds analysis input budget ({total_analysis_input} > {max_analysis_input_chars})"
        )
    if total_analysis_output > max_analysis_output_chars:
        raise PlanValidationError(
            f"plan exceeds analysis output budget ({total_analysis_output} > {max_analysis_output_chars})"
        )
    if total_agent_tokens > max_agent_tokens:
        raise PlanValidationError(f"plan exceeds agent token budget ({total_agent_tokens} > {max_agent_tokens})")
    if total_agent_capabilities > max_agent_capability_budget:
        raise PlanValidationError(
            f"plan exceeds agent capability budget ({total_agent_capabilities} > {max_agent_capability_budget})"
        )
    if total_schedule_seconds > max_schedule_seconds:
        raise PlanValidationError(
            f"plan exceeds schedule bounds budget ({total_schedule_seconds} > {max_schedule_seconds})"
        )
    if total_join_chars > max_join_chars:
        raise PlanValidationError(f"plan exceeds join merge budget ({total_join_chars} > {max_join_chars})")
