from __future__ import annotations

import asyncio
import hashlib
import hmac
import re
import secrets
from collections.abc import Awaitable, Callable, Iterable, Sequence
from datetime import UTC, datetime
from threading import Lock
from typing import Any, ClassVar, cast

from .context import AgentPipelineResult, AgentRequestContext
from .step_conditions import StepConditionMixin
from .step_capabilities import StepCapabilityMixin, _strict_json_object
from .step_execution import (
    ExecutePlanMixin,
    _LedgerAttestation,
    _PlanExecutionLease,
    _missing_agent_result,
    _project_non_retryable_recovery,
)
from .failure_recovery import (
    FailureRecoveryManager,
    StepFailure,
)
from .models import StepConditionRecord, StepExecutionRecord, StepResultRecord
from .permission_receipt import PermissionReceipt
from .planner import (
    AgentStep,
    AnalysisStep,
    AnyPlanStep,
    JoinStep,
    PlanStep,
    PlanStepUnion,
    PlanValidationError,
    ScheduleStep,
    ToolStep,
    canonical_json_bytes,
    strict_json_loads,
    validate_plan,
)
from .recovery_store import SQLiteStepRecoveryStore
from .schema_validation import type_matches, validate_schema
from .step_recovery import StepRecoveryMixin, _PlanCapability, _RecoveryHandle
from .tool_result import ToolResultEnvelope

RecoveryRunner = Callable[[AgentRequestContext], Awaitable[AgentPipelineResult]]
ExecuteRecovery = Callable[[AgentRequestContext, RecoveryRunner], Awaitable[Any]]






class StepExecutor(ExecutePlanMixin, StepCapabilityMixin, StepConditionMixin, StepRecoveryMixin):
    """Validate, authorize, execute, and attest typed plan steps.

    Every execution path is capability-bound: the plan is validated first,
    each step is claimed once, and the result ledger is attested before it can
    satisfy a downstream dependency.  In-process resume handles are single-use;
    the optional durable store contains only the restricted read-step subset.
    """

    max_tool_retries = 1
    _MAX_RECOVERY_ENTRIES = 512
    success_statuses: ClassVar[set[str]] = {"ok", "created"}
    failure_recovery = FailureRecoveryManager()

    def __init__(
        self,
        *,
        recovery_store: SQLiteStepRecoveryStore | None = None,
        recovery_context_factory: Callable[[dict[str, Any]], AgentRequestContext | Awaitable[AgentRequestContext]] | None = None,
        max_plan_steps: int = 32,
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
        if not 1 <= max_plan_steps <= 100:
            raise ValueError("max_plan_steps must be between 1 and 100")
        self._plan_max_steps = max_plan_steps
        if max_retry_budget < 0 or max_timeout_seconds <= 0:
            raise ValueError("invalid plan budget limits")
        self._plan_max_retry_budget = max_retry_budget
        self._plan_max_timeout_seconds = max_timeout_seconds
        variant_limits = (
            max_analysis_input_chars,
            max_analysis_output_chars,
            max_agent_tokens,
            max_agent_capability_budget,
            max_schedule_seconds,
            max_join_chars,
        )
        if any(not isinstance(limit, int) or isinstance(limit, bool) or limit <= 0 for limit in variant_limits):
            raise ValueError("invalid variant plan budget limits")
        self._plan_max_analysis_input_chars = max_analysis_input_chars
        self._plan_max_analysis_output_chars = max_analysis_output_chars
        self._plan_max_agent_tokens = max_agent_tokens
        self._plan_max_agent_capability_budget = max_agent_capability_budget
        self._plan_max_schedule_seconds = max_schedule_seconds
        self._plan_max_join_chars = max_join_chars
        self._allow_external_dependencies = bool(allow_external_dependencies)
        self._recovery_store = recovery_store
        # Persist only identity and typed step data.  On restart this factory
        # must rebuild registry/policy bindings from the current workspace;
        # serializing runtime objects would carry stale callables or secrets.
        self._recovery_context_factory = recovery_context_factory
        self._capability_secret = secrets.token_bytes(32)
        self._executor_identity = secrets.token_hex(16)
        self._validated_results: dict[str, dict[str, _LedgerAttestation]] = {}
        self._capability_states: dict[str, dict[str, str]] = {}
        self._active_step_leases: dict[tuple[str, str], str] = {}
        self._rollback_states: dict[tuple[str, str], str] = {}
        self._resume_capabilities: dict[str, _PlanCapability] = {}
        # A retry may execute a downstream closure, but every chained handle
        # still needs the exact validated graph that minted its capability.
        self._resume_steps: dict[str, tuple[PlanStepUnion, ...]] = {}
        self._consumed_resume_tokens: set[str] = set()
        self._recovery_handles: dict[str, _RecoveryHandle] = {}
        self._recovery_handle_lock = Lock()
        self._compatibility_trace_keys: set[tuple[str, str, str, int, int, str, str, str]] = set()

    @staticmethod
    def _turn_id(ctx: AgentRequestContext, turn_id: str | None = None) -> str:
        """Resolve the semantic turn identity used by scope and recovery checks."""
        return str(turn_id or ctx.turn_id or ctx.extra.get("turn_id") or ctx.request_id or ctx.sid)

    @staticmethod
    def _recovery_context_snapshot(
        ctx: AgentRequestContext,
        *,
        recovery_id: str,
    ) -> dict[str, Any]:
        """Capture only bounded, non-secret request identity for restart rebuilds.

        Messages, credentials, callables, and capability tokens are excluded.
        The current runtime revision fences a recovery against a hot-swapped
        workspace context; a changed revision requires a fresh user action.
        """
        runtime_context = getattr(ctx, "runtime_context", None)
        return {
            "recovery_id": str(recovery_id),
            "sid": str(ctx.sid or "")[:256],
            "workspace_id": str(ctx.workspace_id or "")[:256],
            "session_id": str(ctx.session_id or "")[:256],
            "request_id": str(ctx.request_id or "")[:256],
            "turn_id": str(ctx.turn_id or ctx.extra.get("turn_id") or "")[:256],
            "generation_id": str(ctx.generation_id or "")[:256],
            "interruption_epoch": max(0, int(ctx.interruption_epoch or 0)),
            "runtime_revision": getattr(runtime_context, "revision", None),
            "model": str(ctx.model or "")[:256] or None,
            "max_tokens": max(1, min(262_144, int(ctx.max_tokens or 8192))),
            "permission_scope": str(ctx.permission_scope or "")[:256] or None,
            "autonomy_mode": str(ctx.autonomy_mode or "companion")[:64],
        }

    @staticmethod
    def _is_durable_read_step(ctx: AgentRequestContext, step: ToolStep) -> bool:
        """Return whether a step is safe for the restricted restart path.

        Durable recovery requires a currently registered builtin read tool with
        no confirmation gate.  Registry metadata is evaluated at resume time,
        so a changed or missing definition fails closed.
        """
        registry = getattr(ctx.tool_executor, "registry", None) or ctx.tool_registry
        get_definition = getattr(registry, "get", None)
        definition = get_definition(step.tool_name) if callable(get_definition) else None
        return bool(
            definition is not None
            and getattr(definition, "source", "") == "builtin"
            and getattr(definition, "effect_kind", "unknown") == "read"
            and getattr(definition, "require_confirm", False) is False
        )

    def _decorate_durable_recovery(
        self,
        ctx: AgentRequestContext,
        steps: Sequence[PlanStepUnion],
        failure: StepFailure,
        recovery: dict[str, Any],
        handle: str,
    ) -> dict[str, Any]:
        """Annotate a recovery response only when a restart-safe row exists.

        The opaque in-process handle remains the same.  This method merely
        reports that the failed step also has a bounded durable marker; it never
        turns an unsafe write, dependency, or stale runtime into a resumable
        operation.
        """
        failed_step = next((step for step in steps if getattr(step, "id", None) == failure.step_id), None)
        runtime_context = getattr(ctx, "runtime_context", None)
        runtime_revision = getattr(runtime_context, "revision", None)
        has_fresh_context_boundary = (
            bool(str(ctx.workspace_id or "").strip())
            and isinstance(runtime_revision, int)
            and not isinstance(runtime_revision, bool)
            and runtime_revision > 0
        )
        if (
            isinstance(failed_step, ToolStep)
            and has_fresh_context_boundary
            and self._is_durable_read_step(ctx, failed_step)
        ):
            recovery.update({
                "durable_recovery_id": handle,
                "recovery_schema": "tool-step.v1",
                "durable_available": True,
            })
        return recovery










    @staticmethod
    def _outcome_status(outcome: ToolResultEnvelope) -> str:
        if outcome.outcome == "unknown_effect":
            return "unknown_effect"
        receipt = outcome.permission_receipt
        if receipt is not None and receipt.decision in {"required", "denied"}:
            return f"permission_{receipt.decision}"
        return "ok" if outcome.success else "error"

    @staticmethod
    def _is_terminal_permission(outcome: ToolResultEnvelope | None) -> bool:
        receipt = outcome.permission_receipt if outcome is not None else None
        return bool(receipt is not None and receipt.retryable is False)

    @staticmethod
    def _is_terminal_tool_outcome(outcome: ToolResultEnvelope | None) -> bool:
        return bool(
            outcome is not None
            and (outcome.outcome == "unknown_effect" or outcome.retryable is False)
        )

    def _automatic_tool_retry_budget(
        self,
        ctx: AgentRequestContext,
        tool_name: str,
        requested_budget: int,
        retry_owner: str = "step_executor",
    ) -> int:
        budget = max(0, min(self.max_tool_retries, int(requested_budget)))
        if budget == 0 or retry_owner != "step_executor":
            return 0
        registry = getattr(ctx.tool_executor, "registry", None)
        get_definition = getattr(registry, "get", None)
        definition = get_definition(tool_name) if callable(get_definition) else None
        if (
            definition is None
            or getattr(definition, "risk_level", "high") != "safe"
            or bool(getattr(definition, "require_confirm", False))
        ):
            return 0
        return budget

    def _execution_summary(
        self,
        ordered_steps: Sequence[AnyPlanStep],
        results: list[StepResultRecord],
        *,
        stopped_reason: str | None = None,
    ) -> dict[str, Any]:
        executed_step_ids = {item.step_id for item in results}
        pending_steps = [
            {"step_id": step.id, "title": step.title, "kind": step.kind}
            for step in ordered_steps
            if step.id not in executed_step_ids
        ]
        completed = [item for item in results if item.status in self.success_statuses or item.success is True]
        failed = [
            item for item in results
            if item.status in {"error", "permission_required", "permission_denied", "unknown_effect"}
        ]
        condition_skipped = [item for item in results if item.status == "skipped" and item.error == "condition_not_met"]
        other_skipped = [item for item in results if item.status == "skipped" and item.error != "condition_not_met"]

        if stopped_reason or pending_steps or failed or other_skipped:
            status = "partial" if completed else "failed"
        elif results:
            status = "completed"
        else:
            status = "empty"

        return {
            "status": status,
            "total_steps": len(ordered_steps),
            "completed_steps": len(completed),
            "failed_steps": len(failed),
            "skipped_steps": len(condition_skipped) + len(other_skipped),
            "pending_steps": pending_steps,
            "stopped_reason": stopped_reason,
        }

    def _condition_record(self, step: Any) -> StepConditionRecord | None:
        if step.condition is None:
            return None
        return self._condition_to_record(step.condition)

    def _condition_to_record(self, condition: Any) -> StepConditionRecord:
        return StepConditionRecord(
            source_step_id=getattr(condition, "source_step_id", ""),
            mode=getattr(condition, "mode", "continue_if"),
            status_in=list(getattr(condition, "status_in", []) or []),
            status_not_in=list(getattr(condition, "status_not_in", []) or []),
            content_contains=list(getattr(condition, "content_contains", []) or []),
            error_contains=list(getattr(condition, "error_contains", []) or []),
            all_of=[self._condition_to_record(item) for item in (getattr(condition, "all_of", []) or [])],
            any_of=[self._condition_to_record(item) for item in (getattr(condition, "any_of", []) or [])],
            none_of=[self._condition_to_record(item) for item in (getattr(condition, "none_of", []) or [])],
        )

    def _dependency_text(self, result: StepResultRecord) -> str:
        return "\n".join(
            str(value)
            for value in [result.content, result.reply_preview]
            if value
        )

    def _step_trace_record(self, ctx: AgentRequestContext, step: Any, *, status: str, **kwargs: Any) -> StepExecutionRecord:
        return StepExecutionRecord(
            timestamp=datetime.now(UTC).isoformat(),
            step_id=step.id,
            title=step.title,
            depends_on=list(step.depends_on),
            kind=step.kind,
            status=status,
            request_id=ctx.request_id,
            owner_agent_id=step.owner_agent_id,
            owner_agent_role=step.owner_agent_role,
            route_reason=step.route_reason,
            **kwargs,
        )

    def _emit_finalized_result_trace(
        self,
        ctx: AgentRequestContext,
        step: AnyPlanStep,
        result: StepResultRecord,
    ) -> None:
        if not ctx.trace_store:
            return
        kwargs: dict[str, Any] = {
            "condition": result.condition,
            "success": result.success,
            "error": result.error,
            "prompt": result.content if result.kind == "analysis" else None,
            "tool": result.tool,
            "args": result.args,
            "task_id": result.task_id,
            "mode": result.mode,
            "reply_preview": result.reply_preview,
            "tool_calls_count": result.tool_calls_count,
            "has_pet_control": result.has_pet_control,
            "retry_count": result.retry_count,
            "rollback_status": result.rollback_status,
            "rollback_target": result.rollback_target,
            "capability_id": result.capability_id,
            "capability_type": result.capability_type,
            "capability_kind": result.capability_kind,
            "permission_receipt": result.permission_receipt,
        }
        ctx.trace_store.append(
            "steps",
            self._step_trace_record(ctx, step, status=result.status, **kwargs).to_dict(),
        )

    def _emit_compatibility_trace(
        self,
        ctx: AgentRequestContext,
        step: Any,
        capability: _PlanCapability,
    ) -> None:
        if not ctx.trace_store or not step.compatibility_trace:
            return
        claims = self._decode_capability(ctx, capability)
        trace = step.compatibility_trace
        key = (
            str(claims["fingerprint"]),
            step.id,
            str(trace.get("adapter")),
            int(trace.get("from_version", 0)),
            int(trace.get("to_version", 0)),
            str(claims["nonce"]),
            canonical_json_bytes(
                claims["scope"], path="plan capability scope"
            ).decode("utf-8"),
            str(claims["boundary"].get("ctx_identity")),
        )
        if key in self._compatibility_trace_keys:
            return
        self._compatibility_trace_keys.add(key)
        ctx.trace_store.append("compatibility", {
            **trace,
            "step_id": step.id,
            "plan_version": step.plan_version,
            "plan_fingerprint": claims["fingerprint"],
            "capability_nonce": claims["nonce"],
        })

    @staticmethod
    @staticmethod
    def _validate_schema(value: Any, schema: dict[str, Any], *, path: str) -> None:
        validate_schema(value, schema, path=path)

    @staticmethod
    def _type_matches(value: Any, expected: str, type_map: dict[str, tuple[type[Any], ...]]) -> bool:
        return type_matches(value, expected, type_map)

    @staticmethod
    def _validate_registered_tools(ctx: AgentRequestContext, steps: Sequence[AnyPlanStep]) -> None:
        tool_steps = [step for step in steps if step.kind == "tool"]
        if not tool_steps:
            return
        registry = getattr(ctx.tool_executor, "registry", None) or ctx.tool_registry
        get_definition = getattr(registry, "get", None)
        if not callable(get_definition):
            raise PlanValidationError("tool registry is required for tool plan validation")
        for step in tool_steps:
            tool_name = getattr(step, "tool_name", None)
            arguments = getattr(step, "arguments", None)
            if not tool_name:
                raise PlanValidationError(f"tool step {step.id} has no normalized tool contract")
            definition = get_definition(tool_name)
            if definition is None:
                raise PlanValidationError(f"unknown tool: {tool_name}")
            schema = getattr(definition, "parameters", None)
            if not isinstance(schema, dict):
                raise PlanValidationError(f"tool {tool_name} has no valid parameter schema")
            StepExecutor._validate_schema(arguments, schema, path=f"tool {tool_name} arguments")

    def _validate_policy_preflight(
        self,
        ctx: AgentRequestContext,
        steps: Sequence[AnyPlanStep],
    ) -> None:
        if not any(step.kind == "tool" for step in steps):
            return
        preview = getattr(ctx.tool_executor, "preview_policy", None)
        if not callable(preview):
            raise PlanValidationError(
                "tool executor does not provide side-effect-free policy preview"
            )
        prior_effectful_step = False
        for step in self._order_steps(steps):
            if step.kind == "tool":
                tool_name = str(getattr(step, "tool_name", None) or "")
                arguments = getattr(step, "arguments", None)
                try:
                    decision = preview(tool_name, arguments, ctx=ctx)
                except Exception as exc:
                    raise PlanValidationError(
                        f"policy preview failed for tool step {step.id}: {exc}"
                    ) from exc
                allowed = bool(getattr(decision, "allowed", False))
                require_confirm = bool(getattr(decision, "require_confirm", False))
                reason = str(getattr(decision, "reason", "policy_denied"))
                if not allowed and not require_confirm:
                    raise PlanValidationError(
                        f"policy denied tool step {step.id}: {reason}"
                    )
                if require_confirm and prior_effectful_step:
                    raise PlanValidationError(
                        f"tool step {step.id} requires confirmation before prior effects"
                    )
                prior_effectful_step = True
                continue
            if step.kind in {"agent", "schedule"}:
                prior_effectful_step = True

    def adapt_legacy_plan(self, steps: Sequence[PlanStep]) -> list[PlanStepUnion]:
        adapted: list[PlanStepUnion] = []
        variant_types: dict[str, type[PlanStepUnion]] = {
            "analysis": AnalysisStep,
            "agent": AgentStep,
            "tool": ToolStep,
            "schedule": ScheduleStep,
            "join": JoinStep,
        }
        for step in steps:
            if step.kind not in variant_types:
                raise PlanValidationError(f"legacy step {step.id} has unsupported kind")
            common: dict[str, Any] = {
                "id": step.id,
                "title": step.title,
                "description": step.description,
                "depends_on": list(step.depends_on),
                "condition": step.condition,
                "owner_agent_id": step.owner_agent_id,
                "owner_agent_role": step.owner_agent_role,
                "route_reason": step.route_reason,
                "success_criteria": step.success_criteria,
                "plan_version": 2,
                "compatibility_trace": {
                    "adapter": "legacy_plan_step",
                    "from_version": step.plan_version,
                    "to_version": 2,
                    "preserved_payload": False,
                },
            }
            if step.kind == "tool":
                prompt = str((step.payload or {}).get("prompt") or step.description or "")
                tool_name = step.tool_name
                arguments = dict(step.arguments)
                if not tool_name:
                    tool_name, inferred = self._infer_tool_call(prompt)
                    if not arguments:
                        arguments = inferred
                if not tool_name:
                    raise PlanValidationError(f"legacy tool step {step.id} cannot be normalized")
                common.update({
                    "tool_name": tool_name,
                    "arguments": arguments,
                    "timeout_seconds": step.timeout_seconds or 30,
                    "retry_budget": step.retry_budget,
                    "retry_owner": step.retry_owner,
                    "idempotency_key": step.idempotency_key,
                })
            elif step.kind == "schedule":
                payload = step.payload or {}
                common.update({
                    "schedule_mode": str(payload.get("mode") or "once"),
                    "prompt": str(payload.get("prompt") or step.description),
                    "run_after_seconds": int(payload.get("run_after_seconds") or 0),
                    "interval_seconds": int(payload.get("interval_seconds") or 60),
                    "timezone": str(payload.get("timezone") or "UTC"),
                    "cancellation_key": payload.get("cancellation_key") or f"plan:{step.id}",
                })
            adapted.append(variant_types[step.kind](**common))
        return adapted




    async def rollback_schedule_results(
        self,
        ctx: AgentRequestContext,
        results: list[StepResultRecord],
        *,
        validation_capability: _PlanCapability | None = None,
    ) -> list[StepResultRecord]:
        """Compensate successfully created schedules after a failed plan.

        Each rollback is independently ledger-attested and fenced by the plan
        capability, so a caller cannot remove an unverified or already settled
        task accidentally.
        """
        if validation_capability is None:
            raise PlanValidationError("validated full-plan capability is required for rollback")
        capability, _ = self._validate_execution_slice(
            ctx, [], capability=validation_capability
        )
        if not ctx.scheduler:
            return []
        rollback_results: list[StepResultRecord] = []
        for item in results:
            if item.kind != "schedule" or not item.task_id:
                continue
            rollback_key = (capability.payload, item.step_id)
            rollback_state = self._rollback_states.get(rollback_key, "pending")
            if rollback_state in {"rolling_back", "terminal"}:
                raise PlanValidationError(f"schedule result {item.step_id} rollback already completed")
            attestation = self._validated_results.get(capability.payload, {}).get(item.step_id)
            if attestation is None:
                raise PlanValidationError(f"schedule result {item.step_id} is not ledger-attested")
            stored = self._materialize_attestation(attestation)
            if stored.to_dict() != item.to_dict() or stored.status != "created" or stored.success is not True:
                raise PlanValidationError(f"schedule result {item.step_id} does not match ledger")
            self._rollback_states[rollback_key] = "rolling_back"
            try:
                await ctx.scheduler.remove_task(item.task_id)
            except Exception:
                self._rollback_states[rollback_key] = "failed"
                raise
            self._rollback_states[rollback_key] = "terminal"
            rollback = StepResultRecord(
                step_id=item.step_id,
                title=item.title,
                kind="schedule",
                status="rolled_back",
                description=item.description,
                depends_on=list(item.depends_on),
                task_id=item.task_id,
                mode=item.mode,
                success=False,
                rollback_status="rolled_back",
                rollback_target=item.task_id,
            )
            self._record_validated_result(capability, rollback)
            rollback_results.append(rollback)
            if ctx.trace_store:
                synthetic_step = PlanStep(
                    id=item.step_id,
                    title=item.title,
                    kind="schedule",
                    description=item.description,
                    payload=None,
                    depends_on=list(item.depends_on),
                    owner_agent_id=item.owner_agent_id,
                    owner_agent_role=item.owner_agent_role,
                    route_reason=item.route_reason,
                )
                ctx.trace_store.append("steps", self._step_trace_record(
                    ctx,
                    synthetic_step,
                    status="rolled_back",
                    task_id=item.task_id,
                    mode=item.mode,
                    rollback_status="rolled_back",
                    rollback_target=item.task_id,
                ).to_dict())
        return rollback_results

    def _infer_tool_call(self, prompt: str) -> tuple[str | None, dict[str, Any]]:
        text = (prompt or "").strip()
        if not text:
            return None, {}

        for token in text.split():
            if token.startswith(("http://", "https://")):
                return "browser.open_page", {"url": token}

        if any(keyword in text for keyword in ["打开网页", "打开网址", "打开链接"]):
            url_match = re.search(r"https?://\S+", text)
            return "browser.open_page", {"url": url_match.group(0) if url_match else text}

        open_app_match = re.match(r"打开\s+(.+)$", text)
        if open_app_match:
            return "open_app", {"name": open_app_match.group(1).strip()}

        read_match = re.search(r"(?:读取文件|读文件)\s+(.+)$", text)
        if read_match:
            return "read_file", {"path": read_match.group(1).strip()}

        write_match = re.search(r"写文件\s+(.+?)\s+内容[:：]?\s*(.+)$", text)
        if write_match:
            return "write_file", {
                "path": write_match.group(1).strip(),
                "content": write_match.group(2).strip(),
            }

        return None, {}
