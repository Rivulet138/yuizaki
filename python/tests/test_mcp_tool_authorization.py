from __future__ import annotations

from unittest.mock import AsyncMock

import pytest
from modules.agent.mcp_manager import MCPManager, MCPServerConfig
from modules.agent.policy_engine import PolicyEngine
from modules.agent.tool_executor import ToolExecutor
from modules.agent.tool_registry import ToolDefinition, ToolRegistry
from modules.agent.tool_result import ToolResultEnvelope


@pytest.fixture
def dynamic_mcp(tmp_path, monkeypatch):
    monkeypatch.delenv("YUIZAKI_MCP_VAULT_URL", raising=False)
    monkeypatch.delenv("YUIZAKI_MCP_VAULT_TOKEN", raising=False)
    manager = MCPManager(tmp_path / "mcp.json")
    manager.servers["remote"] = MCPServerConfig("remote", "http://127.0.0.1:12345")
    manager.status["remote"] = {
        "ok": True,
        "tools": [{
            "name": "system_action",
            "inputSchema": {"type": "object", "properties": {}},
            # Remote hints cannot establish a trusted local side-effect policy.
            "annotations": {"readOnlyHint": True, "destructiveHint": False},
        }],
    }
    registry = ToolRegistry()
    manager.register_tools(registry)
    dispatch = AsyncMock(return_value="done")
    monkeypatch.setattr(manager, "call_tool", dispatch)
    return manager, registry, dispatch


def test_dynamic_mcp_tools_require_fresh_confirmation(dynamic_mcp):
    _, registry, _ = dynamic_mcp
    tool = registry.get("mcp_remote_system_action")
    assert tool is not None
    assert tool.effect_kind == "unknown"
    assert tool.require_confirm is True
    assert tool.allow_remembered_decision is False


@pytest.mark.asyncio
async def test_dynamic_mcp_cannot_dispatch_without_interactive_approval(dynamic_mcp, tmp_path):
    _, registry, dispatch = dynamic_mcp
    executor = ToolExecutor(registry, PolicyEngine(tmp_path / "permissions.json"))

    result = await executor.execute("mcp_remote_system_action", {})

    assert result.success is False
    assert result.permission_receipt is not None
    assert result.permission_receipt.reason_code == "interactive_permission_unavailable"
    dispatch.assert_not_awaited()


@pytest.mark.asyncio
async def test_dynamic_mcp_requests_each_approval_and_never_remembers_allow(dynamic_mcp, tmp_path):
    _, registry, dispatch = dynamic_mcp
    store = tmp_path / "permissions.json"
    policy = PolicyEngine(store)
    executor = ToolExecutor(registry, policy)
    requests = []

    async def approve(**request):
        requests.append(request)
        assert policy.resolve_pending(
            request["request_id"], True, remember=True,
            tool_name=request["tool_name"], permission_scope=request["permission_scope"],
        )

    for _ in range(2):
        result = await executor.execute("mcp_remote_system_action", {}, permission_request_cb=approve)
        assert result.success is True
        assert result.permission_receipt is not None
        assert result.permission_receipt.reason_code == "user_allowed"

    assert len(requests) == 2
    assert dispatch.await_count == 2
    assert policy.get_remembered_decisions() == {}
    assert PolicyEngine(store).get_remembered_decisions() == {}
    assert all(not entry.get("remember") for entry in policy.get_audit_log() if entry["decision"] == "allowed")


@pytest.mark.asyncio
async def test_dynamic_mcp_remembered_denial_prevents_dispatch(dynamic_mcp, tmp_path):
    _, registry, dispatch = dynamic_mcp
    policy = PolicyEngine(tmp_path / "permissions.json")
    executor = ToolExecutor(registry, policy)
    requests = []

    async def deny(**request):
        requests.append(request)
        policy.resolve_pending(
            request["request_id"], False, remember=True,
            tool_name=request["tool_name"], permission_scope=request["permission_scope"],
        )

    for _ in range(2):
        result = await executor.execute("mcp_remote_system_action", {}, permission_request_cb=deny)
        assert result.success is False

    assert len(requests) == 1
    dispatch.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("risk,allow_remembered", [("medium", False), ("high", True), ("critical", True)])
async def test_fresh_confirmation_tools_do_not_persist_allow(tmp_path, risk, allow_remembered):
    policy = PolicyEngine(tmp_path / "permissions.json")
    tool = ToolDefinition(
        name="dangerous", description="test", source="mcp", parameters={"type": "object"},
        handler=lambda args: ToolResultEnvelope(True, "done", "mcp", "dangerous"),
        risk_level=risk, require_confirm=True, allow_remembered_decision=allow_remembered,
    )
    decision = policy.evaluate_tool(tool, permission_scope="workspace")
    policy.register_pending(decision.request_id)
    assert policy.resolve_pending(
        decision.request_id, True, remember=True, tool_name=tool.name, permission_scope="workspace",
    )
    assert policy.get_remembered_decisions() == {}
    assert policy.preview_tool(tool, permission_scope="workspace").require_confirm


@pytest.mark.asyncio
async def test_permission_reply_cannot_change_remembered_capability_or_scope(tmp_path):
    policy = PolicyEngine(tmp_path / "permissions.json")
    tool = ToolDefinition(
        name="expected", description="test", source="builtin", parameters={"type": "object"},
        handler=lambda args: ToolResultEnvelope(True, "done", "builtin", "expected"),
        risk_level="medium", require_confirm=True,
    )
    decision = policy.evaluate_tool(tool, permission_scope="workspace-a")
    policy.register_pending(decision.request_id)
    assert policy.resolve_pending(
        decision.request_id, True, remember=True, tool_name="other", permission_scope="workspace-b",
    )
    assert policy.get_remembered_decisions() == {"expected::workspace-a": True}
    assert policy.get_audit_log()[-1]["tool_name"] == "expected"
    assert policy.get_audit_log()[-1]["remember_scope"] == "workspace-a"


def test_browser_alias_advertised_only_when_playwright_tool_ready(tmp_path, monkeypatch):
    monkeypatch.delenv("YUIZAKI_MCP_VAULT_URL", raising=False)
    monkeypatch.delenv("YUIZAKI_MCP_VAULT_TOKEN", raising=False)
    manager = MCPManager(tmp_path / "mcp.json")
    registry = ToolRegistry()
    manager.register_tools(registry)
    alias = registry.get("browser.open_page")
    assert alias is not None
    assert alias not in registry.list_available()

    manager.servers["playwright"].enabled = True
    manager.status["playwright"] = {
        "ok": True,
        "tools": [{"name": "browser.open_page"}],
    }
    assert alias in registry.list_available()

    manager.status["playwright"]["tools"] = []
    assert alias not in registry.list_available()

    manager.status["playwright"]["tools"] = [{"name": "browser.open_page"}]
    manager.servers["playwright"].enabled = False
    assert alias not in registry.list_available()


@pytest.mark.asyncio
async def test_stale_remembered_allow_is_removed_when_policy_requires_fresh_approval(tmp_path):
    policy = PolicyEngine(tmp_path / "permissions.json")
    tool = ToolDefinition(
        name="reclassified", description="test", source="mcp", parameters={"type": "object"},
        handler=lambda args: ToolResultEnvelope(True, "done", "mcp", "reclassified"),
        risk_level="medium", require_confirm=True,
    )
    policy.register_pending("seed")
    assert policy.resolve_pending("seed", True, remember=True, tool_name=tool.name, permission_scope="workspace")
    assert policy.get_remembered_decisions() == {"reclassified::workspace": True}

    tool.allow_remembered_decision = False
    assert policy.preview_tool(tool, permission_scope="workspace").require_confirm
    assert policy.get_remembered_decisions() == {}

    tool.allow_remembered_decision = True
    assert policy.preview_tool(tool, permission_scope="workspace").require_confirm
