"""Capability binding, step leases, and result ledger attestation."""
from __future__ import annotations

import hashlib
import hmac
import secrets
from collections.abc import Iterable, Sequence
from typing import Any, cast

from .context import AgentRequestContext
from .models import StepConditionRecord, StepResultRecord
from .permission_receipt import PermissionReceipt
from .planner import (
    AnyPlanStep,
    PlanStep,
    PlanStepUnion,
    PlanValidationError,
    canonical_json_bytes,
    strict_json_loads,
    validate_plan,
)
from .step_execution import _LedgerAttestation, _PlanExecutionLease
from .step_recovery import _PlanCapability


def _strict_json_object(value: str | bytes, *, path: str) -> dict[str, Any]:
    """Decode one strict JSON object for capability and attestation checks."""
    decoded = strict_json_loads(value, path=path)
    if not isinstance(decoded, dict):
        raise PlanValidationError(f"{path} must be a JSON object")
    return decoded


class StepCapabilityMixin:
    @staticmethod
    def _plan_fingerprint(steps: Sequence[AnyPlanStep]) -> str:
        payload = [step.to_dict() for step in steps]
        encoded = canonical_json_bytes(payload, path="plan fingerprint")
        return hashlib.sha256(encoded).hexdigest()

    @staticmethod
    def _step_fingerprint(step: AnyPlanStep) -> str:
        encoded = canonical_json_bytes(step.to_dict(), path=f"step {step.id} fingerprint")
        return hashlib.sha256(encoded).hexdigest()

    @staticmethod
    def _tool_run_id(
        ctx: AgentRequestContext,
        step: Any,
        capability: _PlanCapability,
        tool_name: str,
        arguments: dict[str, Any],
    ) -> str | None:
        legacy_key = getattr(step, "idempotency_key", None)
        if getattr(step, "plan_version", 2) < 2:
            return legacy_key
        claims = _strict_json_object(capability.payload, path="plan capability")
        scope_value = claims.get("scope")
        scope: dict[str, Any] = scope_value if isinstance(scope_value, dict) else {}
        # The planner seed is stable across resume slices; a capability's full
        # fingerprint is not, because recovery may authorize only the retry closure.
        contract = {
            "workspace_id": str(scope.get("workspace_id") or ctx.workspace_id or ""),
            "session_id": str(scope.get("session_id") or ctx.session_id or ""),
            "turn_id": str(scope.get("turn_id") or ctx.turn_id or ctx.request_id or ctx.sid),
            "plan_version": int(getattr(step, "plan_version", 2)),
            "step_id": str(step.id),
            "tool_name": str(tool_name),
            "arguments": arguments,
            "plan_revision_key": str(legacy_key or ""),
        }
        encoded = canonical_json_bytes(contract, path=f"tool step {step.id} execution identity")
        return f"plan-v2:{hashlib.sha256(encoded).hexdigest()}"

    @staticmethod
    def _scope_binding(ctx: AgentRequestContext) -> dict[str, str]:
        return {
            "workspace_id": str(ctx.workspace_id or ""),
            "session_id": str(ctx.session_id or ""),
            "request_id": str(ctx.request_id or ""),
            "turn_id": str(ctx.turn_id or ctx.extra.get("turn_id") or ""),
            "generation_id": str(ctx.generation_id or ""),
            "interruption_epoch": str(ctx.interruption_epoch),
            "runtime_revision": str(
                getattr(ctx.runtime_context, "revision", None)
                or getattr(ctx.runtime_context, "runtime_revision", None)
                or ""
            ),
            "permission_scope": str(ctx.permission_scope or ""),
        }

    @staticmethod
    def _boundary_binding(ctx: AgentRequestContext) -> dict[str, str]:
        """Bind the capability to the exact runtime callback boundary."""
        tool_executor = ctx.tool_executor
        registry = getattr(tool_executor, "registry", None) or ctx.tool_registry
        return {
            "ctx_identity": str(id(ctx)),
            "tool_executor_identity": str(id(tool_executor)),
            "registry_identity": str(id(registry)),
            "scheduler_identity": str(id(ctx.scheduler)),
            "llm_client_identity": str(id(ctx.llm_client)),
            "generation_manager_identity": str(id(ctx.generation_mgr)),
            "step_executor_identity": str(id(ctx.step_executor)),
            "plugin_manager_identity": str(id(ctx.plugin_manager)),
            "permission_callback_identity": str(id(ctx.permission_request_cb)),
        }

    @staticmethod
    def _callable_identity(value: Any) -> str:
        return f"{id(getattr(value, '__self__', None))}:{id(getattr(value, '__func__', value))}"

    @staticmethod
    def _registry_binding(ctx: AgentRequestContext) -> str:
        registry = getattr(ctx.tool_executor, "registry", None) or ctx.tool_registry
        if registry is None:
            return "none"
        revision = getattr(registry, "revision", None)
        list_definitions = getattr(registry, "list", None)
        definitions: list[dict[str, Any]] = []
        if callable(list_definitions):
            for definition in cast(Iterable[Any], list_definitions()):
                definitions.append({
                    "name": getattr(definition, "name", None),
                    "description": getattr(definition, "description", None),
                    "parameters": getattr(definition, "parameters", None),
                    "risk_level": getattr(definition, "risk_level", None),
                    "require_confirm": getattr(definition, "require_confirm", None),
                    "allow_remembered_decision": getattr(definition, "allow_remembered_decision", None),
                    "tags": getattr(definition, "tags", None),
                    "scopes": getattr(definition, "scopes", None),
                    "source": getattr(definition, "source", None),
                    "handler_identity": StepCapabilityMixin._callable_identity(getattr(definition, "handler", None)),
                    "context_handler_identity": StepCapabilityMixin._callable_identity(getattr(definition, "context_handler", None)),
                    "execution_permit_claims_identity": StepCapabilityMixin._callable_identity(getattr(definition, "execution_permit_claims", None)),
                    "execution_permit_claims_value": repr(getattr(definition, "execution_permit_claims", None)),
                })
        snapshot = canonical_json_bytes(definitions, path="tool registry snapshot")
        policy = getattr(ctx.tool_executor, "policy_engine", None)
        policy_revision = getattr(policy, "revision", None)
        policy_evaluator = StepCapabilityMixin._callable_identity(getattr(policy, "evaluate_tool", None))
        return (
            f"{id(registry)}:{revision!r}:{hashlib.sha256(snapshot).hexdigest()}"
            f":policy:{id(policy)}:{policy_revision!r}:{policy_evaluator}"
        )

    def preflight_plan(self, ctx: AgentRequestContext, steps: list[PlanStepUnion]) -> _PlanCapability:
        """Validate the full graph and mint a capability bound to its runtime."""
        if any(isinstance(step, PlanStep) for step in steps):
            raise PlanValidationError("legacy PlanStep requires explicit adapt_legacy_plan")
        validate_plan(
            steps,
            max_steps=self._plan_max_steps,
            max_retry_budget=self._plan_max_retry_budget,
            max_timeout_seconds=self._plan_max_timeout_seconds,
            max_analysis_input_chars=self._plan_max_analysis_input_chars,
            max_analysis_output_chars=self._plan_max_analysis_output_chars,
            max_agent_tokens=self._plan_max_agent_tokens,
            max_agent_capability_budget=self._plan_max_agent_capability_budget,
            max_schedule_seconds=self._plan_max_schedule_seconds,
            max_join_chars=self._plan_max_join_chars,
            allow_external_dependencies=False,
        )
        self._validate_registered_tools(ctx, steps)
        self._validate_policy_preflight(ctx, steps)
        fingerprint = self._plan_fingerprint(steps)
        claims = {
            "executor_identity": self._executor_identity,
            "fingerprint": fingerprint,
            "nonce": secrets.token_urlsafe(24),
            "step_ids": [step.id for step in steps],
            "step_fingerprints": {step.id: self._step_fingerprint(step) for step in steps},
            "registry_binding": self._registry_binding(ctx),
            "scope": self._scope_binding(ctx),
            "boundary": self._boundary_binding(ctx),
        }
        payload = canonical_json_bytes(claims, path="plan capability claims").decode("utf-8")
        seal = hmac.new(
            self._capability_secret, payload.encode("utf-8"), hashlib.sha256
        ).hexdigest()
        capability = _PlanCapability(payload, seal)
        self._validated_results.setdefault(payload, {})
        self._capability_states.setdefault(payload, {step.id: "pending" for step in steps})
        return capability

    def _decode_capability(self, ctx: AgentRequestContext, capability: object) -> dict[str, Any]:
        """Verify the capability seal and all runtime bindings before use."""
        if not isinstance(capability, _PlanCapability):
            raise PlanValidationError("invalid plan capability type")
        expected = hmac.new(
            self._capability_secret,
            capability.payload.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(expected, capability.seal):
            raise PlanValidationError("invalid plan capability seal")
        claims = _strict_json_object(capability.payload, path="plan capability")
        if claims.get("executor_identity") != self._executor_identity:
            raise PlanValidationError("plan capability belongs to another executor")
        if claims.get("scope") != self._scope_binding(ctx):
            raise PlanValidationError("plan capability scope mismatch")
        if claims.get("boundary") != self._boundary_binding(ctx):
            raise PlanValidationError("plan capability callback boundary mismatch")
        if claims.get("registry_binding") != self._registry_binding(ctx):
            raise PlanValidationError("plan capability registry binding changed")
        return claims

    def _validate_execution_slice(
        self,
        ctx: AgentRequestContext,
        steps: Sequence[AnyPlanStep],
        *,
        capability: _PlanCapability | None,
    ) -> tuple[_PlanCapability, dict[str, Any]]:
        """Prove that a slice belongs to a validated graph and its ledger."""
        if capability is None:
            # A slice without a full-plan capability has no predecessor proof.
            raise PlanValidationError("validated full-plan capability is required")
        claims = self._decode_capability(ctx, capability)
        step_ids = {step.id for step in steps}
        if not step_ids <= set(claims["step_ids"]):
            raise PlanValidationError("execution slice is not part of the validated plan")
        expected_fingerprints = dict(claims["step_fingerprints"])
        for step in steps:
            if expected_fingerprints.get(step.id) != self._step_fingerprint(step):
                raise PlanValidationError(f"step {step.id} changed after plan validation")
        completed_results = self._ledger_results(capability)
        for step in steps:
            missing = [
                dep for dep in step.depends_on
                if dep not in step_ids
                and not self._result_is_completed(completed_results.get(dep))
            ]
            if missing:
                raise PlanValidationError(f"step {step.id} lacks completed predecessor proof: {missing}")
        return capability, claims

    @staticmethod
    def _result_is_completed(result: StepResultRecord | None) -> bool:
        return bool(
            result is not None
            and result.success is True
            and result.status in {"ok", "created"}
        )

    @staticmethod
    def _attest_result(result: StepResultRecord) -> _LedgerAttestation:
        payload = canonical_json_bytes(
            result.to_dict(), path=f"step {result.step_id} result attestation"
        ).decode("utf-8")
        return _LedgerAttestation(payload)

    @staticmethod
    def _materialize_attestation(attestation: _LedgerAttestation) -> StepResultRecord:
        data = _strict_json_object(attestation.payload, path="step result attestation")

        def condition_from_dict(value: Any) -> StepConditionRecord | None:
            if not isinstance(value, dict):
                return None
            return StepConditionRecord(
                source_step_id=str(value.get("source_step_id") or ""),
                mode=str(value.get("mode") or "continue_if"),
                status_in=list(value.get("status_in") or []),
                status_not_in=list(value.get("status_not_in") or []),
                content_contains=list(value.get("content_contains") or []),
                error_contains=list(value.get("error_contains") or []),
                all_of=[item for child in value.get("all_of", []) if (item := condition_from_dict(child)) is not None],
                any_of=[item for child in value.get("any_of", []) if (item := condition_from_dict(child)) is not None],
                none_of=[item for child in value.get("none_of", []) if (item := condition_from_dict(child)) is not None],
            )

        data["condition"] = condition_from_dict(data.get("condition"))
        receipt = data.get("permission_receipt")
        data["permission_receipt"] = PermissionReceipt(**receipt) if isinstance(receipt, dict) else None
        return StepResultRecord(**data)

    def _ledger_results(self, capability: _PlanCapability) -> dict[str, StepResultRecord]:
        return {
            step_id: self._materialize_attestation(attestation)
            for step_id, attestation in self._validated_results.get(capability.payload, {}).items()
        }

    def _record_validated_result(
        self,
        capability: _PlanCapability,
        result: StepResultRecord,
        step: AnyPlanStep | None = None,
    ) -> None:
        if (
            step is not None
            and step.success_criteria is not None
            and result.status != "skipped"
            and result.status not in {"permission_required", "permission_denied", "unknown_effect"}
            and not self._evaluate_predicate(
                step.success_criteria, {step.id: result}, default_result=result
            )
        ):
            result.status = "error"
            result.success = False
            result.error = result.error or "success_criteria_not_met"
        self._validated_results.setdefault(capability.payload, {})[result.step_id] = self._attest_result(result)
        self._capability_states.setdefault(capability.payload, {})[result.step_id] = "terminal"
        self._active_step_leases.pop((capability.payload, result.step_id), None)

    def _claim_step(self, capability: _PlanCapability, step_id: str) -> _PlanExecutionLease:
        state = self._capability_states.setdefault(capability.payload, {}).get(step_id, "pending")
        if state != "pending":
            raise PlanValidationError(f"step {step_id} capability state is {state}; replay is forbidden")
        self._capability_states[capability.payload][step_id] = "running"
        claim_token = secrets.token_urlsafe(24)
        self._active_step_leases[(capability.payload, step_id)] = claim_token
        nonce = str(
            _strict_json_object(capability.payload, path="plan capability").get("nonce")
            or ""
        )
        return _PlanExecutionLease(capability.payload, nonce, step_id, claim_token)

    def _validate_execution_lease(
        self,
        capability: _PlanCapability,
        step_id: str,
        lease: _PlanExecutionLease | None,
    ) -> None:
        if not isinstance(lease, _PlanExecutionLease):
            raise PlanValidationError("active step execution lease is required")
        nonce = str(
            _strict_json_object(capability.payload, path="plan capability").get("nonce")
            or ""
        )
        expected_token = self._active_step_leases.get((capability.payload, step_id))
        if (
            lease.capability_payload != capability.payload
            or lease.capability_nonce != nonce
            or lease.step_id != step_id
            or not expected_token
            or not hmac.compare_digest(lease.claim_token, expected_token)
            or self._capability_states.get(capability.payload, {}).get(step_id) != "running"
        ):
            raise PlanValidationError("step execution lease mismatch")

    def _validate_step_unchanged(
        self,
        ctx: AgentRequestContext,
        step: AnyPlanStep,
        capability: _PlanCapability,
    ) -> None:
        claims = self._decode_capability(ctx, capability)
        expected = dict(claims["step_fingerprints"]).get(step.id)
        if expected != self._step_fingerprint(step):
            raise PlanValidationError(f"step {step.id} changed after plan validation")
