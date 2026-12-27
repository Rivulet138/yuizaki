from __future__ import annotations

from types import SimpleNamespace

import pytest
from modules.agent.policy_engine import PolicyDecision, PolicyEngine
from modules.agent.tool_executor import ToolExecutor
from modules.agent.tool_registry import ToolDefinition, ToolRegistry
from modules.agent.tool_result import ToolResultEnvelope


def _executor(engine):
    tool = ToolDefinition(
        name="policy.test",
        description="Policy adapter test",
        source="builtin",
        risk_level="low",
        parameters={"type": "object"},
        handler=lambda args: ToolResultEnvelope(True, "done", "builtin", "policy.test"),
        effect_kind="read",
    )
    registry = ToolRegistry()
    registry.register(tool)
    return ToolExecutor(registry, policy_engine=engine), tool


@pytest.mark.parametrize("preview", [False, True])
@pytest.mark.parametrize("signature_kind", ["tool_only", "restricted", "kwargs"])
def test_policy_invocation_filters_supported_keywords(preview, signature_kind):
    calls = []
    decision = object()
    args = {"task": "work"}
    candidates = {
        "request_id": "request",
        "permission_scope": "repo",
        "parameters": args,
        "force_confirm": True,
    }

    def tool_only(tool):
        calls.append((tool, {}))
        return decision

    def restricted(tool, *, parameters, force_confirm):
        calls.append((tool, {"parameters": parameters, "force_confirm": force_confirm}))
        return decision

    def kwargs(tool, **kwargs):
        calls.append((tool, kwargs))
        return decision

    evaluators = {"tool_only": tool_only, "restricted": restricted, "kwargs": kwargs}
    evaluator = evaluators[signature_kind]
    executor, tool = _executor(SimpleNamespace(evaluate_tool=evaluator, preview_tool=evaluator))
    if preview:
        result = executor.preview_policy(
            tool.name, args, ctx=SimpleNamespace(**candidates), force_confirmation=True,
        )
    else:
        result = executor._evaluate_policy(tool, **candidates)

    expected = candidates if signature_kind == "kwargs" else (
        {key: candidates[key] for key in ("parameters", "force_confirm")}
        if signature_kind == "restricted" else {}
    )
    assert result is decision
    assert calls == [(tool, expected)]
    if "parameters" in expected:
        assert calls[0][1]["parameters"] is args


def test_preview_uses_default_context_and_confirmation():
    calls = []

    def preview(tool, **kwargs):
        calls.append(kwargs)
        return "preview"

    executor, tool = _executor(SimpleNamespace(preview_tool=preview))
    args = {}
    assert executor.preview_policy(tool.name, args) == "preview"
    assert calls == [{
        "request_id": None,
        "permission_scope": None,
        "parameters": args,
        "force_confirm": False,
    }]


@pytest.mark.parametrize("engine", [SimpleNamespace(), SimpleNamespace(preview_tool=None)])
def test_preview_preserves_errors_and_unknown_tool_precedence(engine):
    executor, tool = _executor(engine)
    with pytest.raises(RuntimeError, match="^Unknown tool: missing$"):
        executor.preview_policy("missing", {})
    with pytest.raises(TypeError, match="^policy engine does not provide side-effect-free preview$"):
        executor.preview_policy(tool.name, {})


def test_preview_does_not_evaluate_or_change_policy_state(tmp_path, monkeypatch):
    store = tmp_path / "permissions.json"
    engine = PolicyEngine(store_file=store)
    executor, tool = _executor(engine)
    tool.risk_level = "high"
    before = (
        dict(engine._pending), dict(engine._permission_metadata),
        dict(engine._remembered), list(engine.get_audit_log()),
    )

    def unexpected_evaluation(*args, **kwargs):
        pytest.fail("preview invoked the stateful evaluator")

    monkeypatch.setattr(engine, "evaluate_tool", unexpected_evaluation)
    decision = executor.preview_policy(tool.name, {"task": "work"})

    assert decision.require_confirm and not decision.allowed
    assert decision.permission_receipt is None
    assert before == (
        dict(engine._pending), dict(engine._permission_metadata),
        dict(engine._remembered), list(engine.get_audit_log()),
    )
    assert not store.exists()


@pytest.mark.asyncio
async def test_execution_preserves_plugin_policy_and_handler_order():
    calls = []
    original_args = {"task": "original"}
    transformed_args = {"task": "transformed"}

    async def before_tool(name, args, ctx):
        assert args is original_args
        calls.append("before_tool")
        return transformed_args

    def evaluate(tool, *, request_id, parameters):
        assert request_id == "request"
        assert parameters is transformed_args
        calls.append("evaluate_tool")
        return PolicyDecision(allowed=True)

    def handler(args):
        assert args is transformed_args
        calls.append("handler")
        return ToolResultEnvelope(True, "done", "builtin", "policy.test")

    executor, tool = _executor(SimpleNamespace(evaluate_tool=evaluate))
    tool.handler = handler
    result = await executor.execute(
        tool.name, original_args,
        plugin_manager=SimpleNamespace(before_tool=before_tool),
        request_id="request",
    )

    assert result.success
    assert calls == ["before_tool", "evaluate_tool", "handler"]
