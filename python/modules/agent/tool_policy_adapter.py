from __future__ import annotations

import inspect
from typing import Any

from .policy_engine import PolicyEngine
from .tool_registry import ToolRegistry


def evaluate_policy(
    policy_engine: PolicyEngine,
    tool: Any,
    *,
    request_id: str | None,
    permission_scope: str | None,
    parameters: dict[str, Any],
    force_confirm: bool,
) -> Any:
    evaluator = policy_engine.evaluate_tool
    signature = inspect.signature(evaluator)
    accepts_kwargs = any(
        parameter.kind == inspect.Parameter.VAR_KEYWORD
        for parameter in signature.parameters.values()
    )
    candidates = {
        "request_id": request_id,
        "permission_scope": permission_scope,
        "parameters": parameters,
        "force_confirm": force_confirm,
    }
    kwargs = {
        key: value
        for key, value in candidates.items()
        if accepts_kwargs or key in signature.parameters
    }
    return evaluator(tool, **kwargs)


def preview_policy(
    registry: ToolRegistry,
    policy_engine: PolicyEngine,
    tool_name: str,
    args: dict[str, Any],
    *,
    ctx: Any = None,
    force_confirmation: bool = False,
) -> Any:
    """Evaluate an explicit tool step without audit, receipt, or pending state."""

    tool = registry.get(tool_name)
    if tool is None:
        raise RuntimeError(f"Unknown tool: {tool_name}")
    evaluator = getattr(policy_engine, "preview_tool", None)
    if not callable(evaluator):
        raise TypeError("policy engine does not provide side-effect-free preview")
    signature = inspect.signature(evaluator)
    accepts_kwargs = any(
        parameter.kind == inspect.Parameter.VAR_KEYWORD
        for parameter in signature.parameters.values()
    )
    candidates = {
        "request_id": getattr(ctx, "request_id", None),
        "permission_scope": getattr(ctx, "permission_scope", None),
        "parameters": args,
        "force_confirm": force_confirmation,
    }
    kwargs = {
        key: value
        for key, value in candidates.items()
        if accepts_kwargs or key in signature.parameters
    }
    return evaluator(tool, **kwargs)
