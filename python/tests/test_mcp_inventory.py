from __future__ import annotations

from types import SimpleNamespace

import pytest
from modules.agent import mcp_inventory
from modules.agent.mcp_manager import MCPManager
from modules.agent.models import MCPInventoryItem


@pytest.fixture(params=["module", "manager"])
def inventory(request):
    # Both entry points must work without initializing a store or transport.
    if request.param == "manager":
        return MCPManager.__new__(MCPManager)
    return SimpleNamespace(
        _empty_inventory=mcp_inventory.empty_inventory,
        _coerce_inventory_items=mcp_inventory.coerce_inventory_items,
        _inventory_from_manifest=mcp_inventory.inventory_from_manifest,
    )


def test_empty_inventory_is_fresh(inventory):
    result = inventory._empty_inventory("unavailable")
    assert result == {
        "tools_count": 0, "resources_count": 0, "prompts_count": 0,
        "tools": [], "resources": [], "prompts": [],
        "inventory_error": "unavailable",
    }
    result["tools"].append("changed")
    assert result["resources"] == result["prompts"] == []
    assert inventory._empty_inventory()["tools"] == []
    assert inventory._empty_inventory()["inventory_error"] is None


@pytest.mark.parametrize("value", [None, {}, "tool", ("tool",)])
def test_coerce_inventory_requires_list(inventory, value):
    assert inventory._coerce_inventory_items(value) == []


def test_coerce_inventory_aliases_and_invalid_items(inventory):
    schema = {"type": "object"}
    assert inventory._coerce_inventory_items([
        " plain ", " ", None, 1, {}, {"name": " "}, {"name": 3, "id": "ignored"},
        {"name": " preferred ", "id": "ignored", "description": "primary",
         "desc": "ignored", "input_schema": schema, "inputSchema": {"ignored": True}},
        {"id": " alias ", "desc": "alternate", "inputSchema": schema},
        {"name": "legacy", "description": 3, "schema": schema},
        {"name": "fallback", "input_schema": {}, "inputSchema": schema},
        {"name": "invalid-schema", "input_schema": "invalid", "schema": schema},
    ]) == [
        MCPInventoryItem(name="plain"),
        MCPInventoryItem(name="preferred", description="primary", input_schema=schema),
        MCPInventoryItem(name="alias", description="alternate", input_schema=schema),
        MCPInventoryItem(name="legacy", input_schema=schema),
        MCPInventoryItem(name="fallback", input_schema=schema),
        MCPInventoryItem(name="invalid-schema"),
    ]


@pytest.mark.parametrize("payload", [None, [], "invalid"])
@pytest.mark.parametrize("error", [None, "", "upstream failed"])
def test_invalid_manifest_preserves_error_fallback(inventory, payload, error):
    assert inventory._inventory_from_manifest(payload, error) == inventory._empty_inventory(
        error or "manifest payload is not an object"
    )


def test_manifest_serializes_normalized_items_and_counts(inventory):
    payload = {"tools": [" search ", None], "resources": [{"id": "file"}],
               "prompts": [{"name": "ask", "desc": "question"}], "tools_count": 99}
    assert inventory._inventory_from_manifest(payload, "partial") == {
        "tools_count": 1, "resources_count": 1, "prompts_count": 1,
        "tools": [{"name": "search", "description": "", "input_schema": None}],
        "resources": [{"name": "file", "description": "", "input_schema": None}],
        "prompts": [{"name": "ask", "description": "question", "input_schema": None}],
        "inventory_error": "partial",
    }
    assert payload["tools"] == [" search ", None]
    assert inventory._inventory_from_manifest({}) == inventory._empty_inventory()
