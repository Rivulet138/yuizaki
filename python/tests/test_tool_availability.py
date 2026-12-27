from __future__ import annotations

from types import SimpleNamespace

import pytest
from modules.agent import desktop_actions
from modules.agent.capability_registry import CapabilityRegistry
from modules.agent.desktop_actions import (
    DesktopActionController,
    register_desktop_action_tools,
)
from modules.agent.tool_loop import _build_openai_tools, _filtered_tool_definitions
from modules.agent.tool_registry import ToolDefinition, ToolRegistry
from modules.agent.tool_result import ToolResultEnvelope

DESKTOP_NAMES = {
    "desktop.list_windows",
    "desktop.preview_action",
    "desktop.focus_window",
    "desktop.request_close",
    "desktop.close_window",
}


def _tool(name="test.available", **kwargs):
    return ToolDefinition(
        name=name,
        description="available test tool",
        source="builtin",
        parameters={"type": "object", "properties": {}},
        handler=lambda _args: ToolResultEnvelope(True, "done", "builtin", name),
        **kwargs,
    )


def _assert_advertised(registry, expected):
    assert {item.name for item in registry.list_available()} == expected
    assert {
        item["function"]["name"] for item in registry.list_openai_tools()
    } == expected
    assert {item["id"] for item in registry.list_capabilities()} == expected
    snapshot = CapabilityRegistry(registry).snapshot()
    tools = [item for item in snapshot["capabilities"] if item["type"] == "tool"]
    assert {item["id"] for item in tools} == expected
    assert snapshot["summary"]["builtin"] == len(expected)
    assert snapshot["summary"]["total"] == len(snapshot["capabilities"])
    assert {
        item.name for item in registry.rank_candidates("available desktop", limit=20)
    } == expected
    definitions = _filtered_tool_definitions(
        SimpleNamespace(provider="openai", model="gpt-4o"),
        registry,
        allowed_tool_names=sorted(expected | DESKTOP_NAMES),
        preferred_tool_names=sorted(DESKTOP_NAMES),
    )
    assert {item.name for item in definitions} == expected
    schemas, aliases = _build_openai_tools(definitions)
    assert set(aliases.values()) == expected
    assert {item["function"]["name"] for item in schemas} == set(aliases)
    snapshot_by_id = {item["id"]: item for item in tools}
    model_schema_by_registry_id = {
        aliases[item["function"]["name"]]: item["function"]["parameters"]
        for item in schemas
    }
    assert model_schema_by_registry_id == {
        name: snapshot_by_id[name]["inputSchema"] for name in expected
    }
    return tools


def test_dynamic_availability_updates_all_advertisements_without_reregistration():
    registry = ToolRegistry()
    state = {"ready": False}
    dynamic = _tool()
    registry.register(dynamic, availability_check=lambda: state["ready"])
    registry.register(_tool("test.always"))
    revision = registry.revision

    _assert_advertised(registry, {"test.always"})
    assert registry.get(dynamic.name) is dynamic
    assert registry.list() == [dynamic, registry.get("test.always")]
    state["ready"] = True
    _assert_advertised(registry, {"test.available", "test.always"})
    state["ready"] = False
    _assert_advertised(registry, {"test.always"})
    assert registry.revision == revision


def test_default_availability_and_reregister_without_check_clear_prior_check():
    registry = ToolRegistry()
    tool = _tool()
    registry.register(tool, availability_check=lambda: False)
    assert registry.list_available() == []

    registry.register(tool)

    assert registry.list_available() == [tool]
    assert registry.get(tool.name) is tool
    assert registry.list() == [tool]


def test_availability_probe_failure_hides_only_affected_tool():
    def unavailable():
        raise RuntimeError("host disconnected")

    registry = ToolRegistry()
    registry.register(_tool(), availability_check=unavailable)
    registry.register(_tool("test.always"))
    _assert_advertised(registry, {"test.always"})
    assert len(registry.list()) == 2


@pytest.mark.parametrize("enabled", [False, True])
@pytest.mark.parametrize("host_available", [False, True])
def test_native_desktop_advertisement_requires_enabled_controller_and_host(
    monkeypatch,
    enabled,
    host_available,
):
    # Exercise the existing status probe without resolving any native driver.
    monkeypatch.setattr(
        desktop_actions,
        "os",
        SimpleNamespace(
            name="posix",
            environ={"XDG_SESSION_TYPE": "x11", "DISPLAY": ":0"}
            if host_available
            else {},
        ),
    )
    monkeypatch.setattr(desktop_actions, "sys", SimpleNamespace(platform="linux"))
    monkeypatch.setattr(
        desktop_actions.ctypes.util,
        "find_library",
        lambda _name: "X11" if host_available else None,
    )
    controller = DesktopActionController(enabled=enabled)
    registry = ToolRegistry()
    register_desktop_action_tools(registry, controller=controller)

    tools = _assert_advertised(
        registry, DESKTOP_NAMES if enabled and host_available else set()
    )
    assert {tool.name for tool in registry.list()} == DESKTOP_NAMES
    assert controller.adapter._resolved is None
    if tools:
        focus = next(item for item in tools if item["id"] == "desktop.focus_window")
        assert focus == {
            "id": "desktop.focus_window",
            "name": "desktop.focus_window",
            "description": "Focus one previewed target lease after explicit application permission.",
            "type": "tool",
            "kind": "builtin-tool",
            "source": "builtin",
            "riskLevel": "low",
            "requiresApproval": True,
            "owner": "yuizaki.builtin-tools",
            "tags": ["desktop", "window", "side-effect", "focus"],
            "contributionCategories": [],
            "scopes": ["desktop:focus"],
            "inputSchema": registry.get("desktop.focus_window").parameters,
            "outputSchema": {},
            "timeoutMs": None,
            "memoryHooks": [],
            "observability": {"trace": True, "audit": True},
            "parameters": registry.get("desktop.focus_window").parameters,
        }


def test_native_desktop_advertisement_tracks_disable_stop_rearm_and_lease_expiry(
    monkeypatch,
):
    monkeypatch.setattr(
        desktop_actions,
        "os",
        SimpleNamespace(
            name="posix",
            environ={"XDG_SESSION_TYPE": "x11", "DISPLAY": ":0"},
        ),
    )
    monkeypatch.setattr(desktop_actions, "sys", SimpleNamespace(platform="linux"))
    monkeypatch.setattr(
        desktop_actions.ctypes.util, "find_library", lambda _name: "X11"
    )
    now = [100.0]
    controller = DesktopActionController(enabled=True, clock=lambda: now[0])
    registry = ToolRegistry()
    register_desktop_action_tools(registry, controller=controller)
    revision = registry.revision
    _assert_advertised(registry, DESKTOP_NAMES)
    controller.set_enabled(False)
    _assert_advertised(registry, set())
    controller.set_enabled(True)
    _assert_advertised(registry, DESKTOP_NAMES)
    controller.emergency_stop()
    _assert_advertised(registry, set())
    controller.rearm()
    _assert_advertised(registry, DESKTOP_NAMES)
    now[0] += 1000
    _assert_advertised(registry, set())
    assert registry.revision == revision


def test_hidden_desktop_tools_keep_execution_defenses():
    registry = ToolRegistry()
    register_desktop_action_tools(registry)
    for name in DESKTOP_NAMES:
        tool = registry.get(name)
        outcome = tool.handler({})
        assert not outcome.success
        assert "DA_HOST_BINDING_REQUIRED" in outcome.error
        assert tool.context_handler is not None
    for name in (
        "desktop.focus_window",
        "desktop.request_close",
        "desktop.close_window",
    ):
        tool = registry.get(name)
        assert tool.require_confirm
        assert not tool.allow_remembered_decision
        assert tool.execution_permit_claims is not None
