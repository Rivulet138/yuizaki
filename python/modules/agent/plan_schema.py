from __future__ import annotations

import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, field
from typing import Any, ClassVar, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .plan_json import PlanValidationError, canonical_json_bytes, strict_json_loads

StepKind = Literal["analysis", "agent", "tool", "schedule", "join"]
PREDICATE_OPERATORS = {
    "status_in",
    "status_not_in",
    "content_contains",
    "error_contains",
    "all",
    "any",
    "none",
}
RETRY_OWNERS = {"step_executor", "provider", "tool_adapter", "none"}


def _legacy_integer(value: Any, *, path: str) -> int:
    """Normalize the explicit v1 adapter without accepting lossy coercions."""

    if type(value) is int:
        return value
    if isinstance(value, str) and re.fullmatch(r"[+-]?\d+", value.strip()):
        return int(value)
    raise PlanValidationError(f"{path} must be an integer")


def _legacy_timeout(value: Any, *, path: str) -> int | float:
    if type(value) is int:
        return value
    if type(value) is float and math.isfinite(value):
        return value
    if isinstance(value, str):
        if re.fullmatch(r"[+-]?\d+", value.strip()):
            return int(value)
        try:
            parsed = float(value.strip())
        except ValueError as exc:
            raise PlanValidationError(f"{path} must be a finite number") from exc
        if math.isfinite(parsed):
            return parsed
    raise PlanValidationError(f"{path} must be a finite number")


@dataclass
class PredicateNode:
    """Closed, data-only predicate AST used by plan success criteria.

    The node is deliberately not executable Python.  Runtime evaluation is
    implemented by the step executor using an allow-listed operator set.
    """

    op: str
    source_step_id: str | None = None
    values: list[str] = field(default_factory=list)
    children: list[PredicateNode] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {"op": self.op}
        if self.source_step_id:
            data["source_step_id"] = self.source_step_id
        if self.values:
            data["values"] = list(self.values)
        if self.children:
            data["children"] = [child.to_dict() for child in self.children]
        return data


@dataclass
class PlanStep:
    id: str
    title: str
    # ``action`` was the pre-typed default. It is normalized to ``agent`` in
    # __post_init__ so persisted legacy plans retain their behavior.
    kind: StepKind | str = "action"
    description: str = ""
    payload: dict[str, Any] | None = None
    depends_on: list[str] = field(default_factory=list)
    condition: StepCondition | None = None
    owner_agent_id: str | None = None
    owner_agent_role: str | None = None
    route_reason: str | None = None
    # Typed tool contract.  ``payload.prompt`` remains accepted during the
    # migration window, but new plans should populate these fields directly.
    tool_name: str | None = None
    arguments: dict[str, Any] = field(default_factory=dict)
    timeout_seconds: int | float | None = None
    retry_budget: int = 0
    idempotency_key: str | None = None
    success_criteria: PredicateNode | dict[str, Any] | None = None
    retry_owner: str = "step_executor"
    plan_version: int = 2
    compatibility_trace: dict[str, Any] | None = None

    def __post_init__(self) -> None:
        if self.kind == "action":
            self.kind = "agent"
        if self.payload is not None and not isinstance(self.payload, dict):
            raise PlanValidationError("step payload must be an object")
        payload = self.payload or {}
        legacy_prompt = bool(payload.get("prompt"))
        # Backward-compatible adapter: copy the old shape into typed fields,
        # while retaining payload for old tracing/transport consumers.
        if self.tool_name is None and payload.get("tool_name"):
            self.tool_name = str(payload["tool_name"])
        if not self.arguments and isinstance(payload.get("arguments"), dict):
            self.arguments = dict(payload["arguments"])
        if self.timeout_seconds is None and payload.get("timeout_seconds") is not None:
            self.timeout_seconds = _legacy_timeout(
                payload["timeout_seconds"], path="legacy timeout_seconds"
            )
        if self.retry_budget == 0 and payload.get("retry_budget") is not None:
            self.retry_budget = _legacy_integer(
                payload["retry_budget"], path="legacy retry_budget"
            )
        if self.idempotency_key is None and "idempotency_key" in payload:
            self.idempotency_key = payload["idempotency_key"]
        if self.success_criteria is None and payload.get("success_criteria") is not None:
            self.success_criteria = payload["success_criteria"]
        if not self.description and payload.get("prompt"):
            self.description = str(payload["prompt"])
        if legacy_prompt and self.kind == "tool":
            self.plan_version = 1
            self.compatibility_trace = {
                "adapter": "legacy_prompt",
                "from_version": 1,
                "to_version": 2,
                "preserved_payload": True,
            }
        elif self.kind == "tool" and type(self) is PlanStep and self.tool_name is None:
            self.plan_version = 1
            self.compatibility_trace = {
                "adapter": "legacy_untyped_tool",
                "from_version": 1,
                "to_version": 2,
                "preserved_payload": True,
            }
        if self.kind == "tool" and self.plan_version >= 2 and (self.tool_name is not None or self.arguments or type(self) is not PlanStep):
            # Typed tool steps always have a closed execution contract. These
            # defaults keep source-compatible constructors deterministic.
            if self.timeout_seconds is None:
                self.timeout_seconds = 30
            if self.idempotency_key is None:
                self.idempotency_key = f"plan:{self.id}"
            if self.success_criteria is None:
                self.success_criteria = {"op": "status_in", "values": ["ok", "created"]}
            self.retry_owner = self.retry_owner or "step_executor"

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        if isinstance(self.success_criteria, PredicateNode):
            data["success_criteria"] = self.success_criteria.to_dict()
        return data


@dataclass(frozen=True)
class _TypedStepBase:
    id: str
    title: str
    kind: StepKind = field(default="agent", init=False)
    description: str = ""
    payload: dict[str, Any] | None = None
    depends_on: list[str] = field(default_factory=list)
    condition: StepCondition | None = None
    owner_agent_id: str | None = None
    owner_agent_role: str | None = None
    route_reason: str | None = None
    success_criteria: PredicateNode | dict[str, Any] | None = None
    plan_version: int = 2
    compatibility_trace: dict[str, Any] | None = None
    expected_kind: ClassVar[str] = "agent"
    legacy_payload_keys: ClassVar[frozenset[str]] = frozenset({"prompt"})

    def __post_init__(self) -> None:
        if self.kind != self.expected_kind:
            raise PlanValidationError(f"{type(self).__name__} requires kind={self.expected_kind!r}")
        if self.payload is not None and not isinstance(self.payload, dict):
            raise PlanValidationError("step payload must be an object")
        if self.payload is not None:
            if self.plan_version != 1:
                raise PlanValidationError("typed v2 steps do not accept payload; use plan_version=1 legacy adapter")
            unsupported = set(self.payload) - self.legacy_payload_keys
            if unsupported:
                raise PlanValidationError(
                    f"legacy {self.kind} payload contains unsupported fields: {sorted(unsupported)!r}"
                )
            if not self.description and self.payload.get("prompt"):
                object.__setattr__(self, "description", str(self.payload["prompt"]))
            if self.compatibility_trace is None:
                object.__setattr__(self, "compatibility_trace", {
                    "adapter": "legacy_typed_payload",
                    "from_version": 1,
                    "to_version": 2,
                    "preserved_payload": True,
                })

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        if isinstance(self.success_criteria, PredicateNode):
            data["success_criteria"] = self.success_criteria.to_dict()
        return data


@dataclass(frozen=True)
class AnalysisStep(_TypedStepBase):
    kind: Literal["analysis"] = field(default="analysis", init=False)
    max_input_chars: int = 32768
    max_output_chars: int = 8192
    expected_kind: ClassVar[str] = "analysis"


@dataclass(frozen=True)
class AgentStep(_TypedStepBase):
    kind: Literal["agent"] = field(default="agent", init=False)
    model: str | None = None
    max_tokens: int = 8192
    capability_budget: int = 16
    expected_kind: ClassVar[str] = "agent"


@dataclass(frozen=True)
class ToolStep(_TypedStepBase):
    kind: Literal["tool"] = field(default="tool", init=False)
    tool_name: str | None = None
    arguments: dict[str, Any] = field(default_factory=dict)
    timeout_seconds: int | float = 30
    retry_budget: int = 0
    retry_owner: str = "step_executor"
    idempotency_key: str | None = None
    expected_kind: ClassVar[str] = "tool"
    legacy_payload_keys: ClassVar[frozenset[str]] = frozenset({
        "prompt", "tool_name", "arguments", "timeout_seconds", "retry_budget",
        "retry_owner", "idempotency_key", "success_criteria",
    })

    def __post_init__(self) -> None:
        super().__post_init__()
        payload = self.payload or {}
        if self.plan_version == 1:
            if self.tool_name is None and payload.get("tool_name"):
                object.__setattr__(self, "tool_name", str(payload["tool_name"]))
            if not self.arguments and isinstance(payload.get("arguments"), dict):
                object.__setattr__(self, "arguments", dict(payload["arguments"]))
            if payload.get("timeout_seconds") is not None and self.timeout_seconds == 30:
                object.__setattr__(self, "timeout_seconds", _legacy_timeout(
                    payload["timeout_seconds"], path="legacy timeout_seconds"
                ))
            if payload.get("retry_budget") is not None and self.retry_budget == 0:
                object.__setattr__(self, "retry_budget", _legacy_integer(
                    payload["retry_budget"], path="legacy retry_budget"
                ))
            if payload.get("retry_owner") and self.retry_owner == "step_executor":
                object.__setattr__(self, "retry_owner", str(payload["retry_owner"]))
            if self.idempotency_key is None and "idempotency_key" in payload:
                object.__setattr__(self, "idempotency_key", payload["idempotency_key"])
            if self.success_criteria is None and payload.get("success_criteria") is not None:
                object.__setattr__(self, "success_criteria", payload["success_criteria"])
        if self.idempotency_key is None:
            object.__setattr__(self, "idempotency_key", f"plan:{self.id}")
        if self.success_criteria is None:
            object.__setattr__(
                self,
                "success_criteria",
                {"op": "status_in", "values": ["ok", "created"]},
            )


@dataclass(frozen=True)
class ScheduleStep(_TypedStepBase):
    kind: Literal["schedule"] = field(default="schedule", init=False)
    schedule_mode: Literal["once", "interval"] = "once"
    prompt: str = ""
    run_after_seconds: int = 0
    interval_seconds: int = 60
    timezone: str = "UTC"
    cancellation_key: str | None = None
    expected_kind: ClassVar[str] = "schedule"
    legacy_payload_keys: ClassVar[frozenset[str]] = frozenset({
        "mode", "prompt", "run_after_seconds", "interval_seconds", "timezone",
        "cancellation_key",
    })

    def __post_init__(self) -> None:
        super().__post_init__()
        payload = self.payload or {}
        if self.plan_version == 1:
            if payload.get("mode"):
                object.__setattr__(self, "schedule_mode", str(payload["mode"]))
            if payload.get("prompt") and not self.prompt:
                object.__setattr__(self, "prompt", str(payload["prompt"]))
            if payload.get("run_after_seconds") is not None:
                object.__setattr__(self, "run_after_seconds", int(payload["run_after_seconds"]))
            if payload.get("interval_seconds") is not None:
                object.__setattr__(self, "interval_seconds", int(payload["interval_seconds"]))
            if payload.get("timezone"):
                object.__setattr__(self, "timezone", str(payload["timezone"]))
            if payload.get("cancellation_key"):
                object.__setattr__(self, "cancellation_key", str(payload["cancellation_key"]))
        object.__setattr__(self, "cancellation_key", self.cancellation_key or f"plan:{self.id}")


@dataclass(frozen=True)
class JoinStep(_TypedStepBase):
    kind: Literal["join"] = field(default="join", init=False)
    merge_policy: Literal["any_success", "all_success"] = "any_success"
    max_merged_chars: int = 16384
    expected_kind: ClassVar[str] = "join"


PlanStepUnion = AnalysisStep | AgentStep | ToolStep | ScheduleStep | JoinStep
AnyPlanStep = PlanStep | PlanStepUnion


@dataclass
class StepCondition:
    source_step_id: str = ""
    mode: str = "continue_if"
    status_in: list[str] = field(default_factory=list)
    status_not_in: list[str] = field(default_factory=list)
    content_contains: list[str] = field(default_factory=list)
    error_contains: list[str] = field(default_factory=list)
    all_of: list[StepCondition] = field(default_factory=list)
    any_of: list[StepCondition] = field(default_factory=list)
    none_of: list[StepCondition] = field(default_factory=list)
    # Optional closed predicate form. Existing fields are retained for wire
    # compatibility and are treated as an equivalent allow-listed AST.
    predicate: PredicateNode | dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        if isinstance(self.predicate, PredicateNode):
            data["predicate"] = self.predicate.to_dict()
        return data

    def to_predicate(self) -> PredicateNode | dict[str, Any] | None:
        if self.predicate is not None:
            return self.predicate
        children: list[PredicateNode | dict[str, Any]] = []
        for op, values in (
            ("status_in", self.status_in),
            ("status_not_in", self.status_not_in),
            ("content_contains", self.content_contains),
            ("error_contains", self.error_contains),
        ):
            if values:
                children.append(PredicateNode(op=op, source_step_id=self.source_step_id, values=list(values)))
        for op, conditions in (("all", self.all_of), ("any", self.any_of), ("none", self.none_of)):
            nested = [item.to_predicate() for item in conditions]
            if nested:
                children.append({"op": op, "children": [item for item in nested if item is not None]})
        if not children:
            return None
        return children[0] if len(children) == 1 else {"op": "all", "children": children}


PlanMode = Literal["immediate", "scheduled_once", "scheduled_interval", "mixed"]
PlanOutcome = Literal["execute", "clarification_required", "refused"]


@dataclass
class PlanResult:
    goal: str
    mode: PlanMode = "immediate"
    steps: list[PlanStepUnion] = field(default_factory=list)
    delay_seconds: int | None = None
    interval_seconds: int | None = None
    immediate_steps: list[PlanStepUnion] = field(default_factory=list)
    scheduled_steps: list[PlanStepUnion] = field(default_factory=list)
    outcome: PlanOutcome = "execute"
    clarification_question: str | None = None
    refusal_reason: str | None = None
    compatibility_trace: dict[str, Any] | None = None

    def validate(self, *, max_steps: int = 32, max_retry_budget: int = 8, max_timeout_seconds: int = 900) -> None:
        validate_plan(
            self.steps,
            max_steps=max_steps,
            max_retry_budget=max_retry_budget,
            max_timeout_seconds=max_timeout_seconds,
        )



from .plan_validation import _validate_predicate, validate_plan


__all__ = [
    "PREDICATE_OPERATORS",
    "RETRY_OWNERS",
    "AgentStep",
    "AnalysisStep",
    "AnyPlanStep",
    "JoinStep",
    "PlanMode",
    "PlanOutcome",
    "PlanResult",
    "PlanStep",
    "PlanStepUnion",
    "PlanValidationError",
    "PredicateNode",
    "ScheduleStep",
    "StepCondition",
    "StepKind",
    "ToolStep",
    "canonical_json_bytes",
    "strict_json_loads",
    "validate_plan",
]
