from __future__ import annotations

from typing import Any

from .models import MCPInventoryItem


def empty_inventory(inventory_error: str | None = None) -> dict[str, Any]:
    return {
        "tools_count": 0,
        "resources_count": 0,
        "prompts_count": 0,
        "tools": [],
        "resources": [],
        "prompts": [],
        "inventory_error": inventory_error,
    }


def coerce_inventory_items(value: Any) -> list[MCPInventoryItem]:
    if not isinstance(value, list):
        return []
    items: list[MCPInventoryItem] = []
    for item in value:
        if isinstance(item, str):
            if item.strip():
                items.append(MCPInventoryItem(name=item.strip()))
            continue
        if not isinstance(item, dict):
            continue
        name = item.get("name") or item.get("id")
        if not isinstance(name, str) or not name.strip():
            continue
        description = item.get("description") or item.get("desc") or ""
        raw_schema = item.get("input_schema") or item.get("inputSchema") or item.get("schema")
        items.append(MCPInventoryItem(
            name=name.strip(),
            description=description if isinstance(description, str) else "",
            input_schema=raw_schema if isinstance(raw_schema, dict) else None,
        ))
    return items


def inventory_from_manifest(payload: Any, inventory_error: str | None = None) -> dict[str, Any]:
    if not isinstance(payload, dict):
        return empty_inventory(inventory_error or "manifest payload is not an object")
    tools = coerce_inventory_items(payload.get("tools"))
    resources = coerce_inventory_items(payload.get("resources"))
    prompts = coerce_inventory_items(payload.get("prompts"))
    return {
        "tools_count": len(tools),
        "resources_count": len(resources),
        "prompts_count": len(prompts),
        "tools": [item.to_dict() for item in tools],
        "resources": [item.to_dict() for item in resources],
        "prompts": [item.to_dict() for item in prompts],
        "inventory_error": inventory_error,
    }
