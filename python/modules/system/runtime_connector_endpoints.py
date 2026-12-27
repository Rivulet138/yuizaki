"""Provider and connector registry endpoints."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Coroutine
from typing import Any

from .connector_registry import build_connector_registry_snapshot
from .provider_registry import build_provider_registry_snapshot

activity_logger = logging.getLogger("yuizaki.activity")


def build_provider_registry_endpoint(
    *,
    config_snapshot_provider: Callable[[], dict[str, Any]],
    health_providers: dict[str, Callable[..., Any]],
    client_providers: dict[str, Callable[[], Any]],
) -> Callable[[], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint() -> dict[str, Any]:
        return await build_provider_registry_snapshot(
            config_snapshot_provider=config_snapshot_provider,
            health_providers=health_providers,
            client_providers=client_providers,
        )

    return _endpoint


def build_connector_registry_endpoint(
    *,
    mcp_manager: Any,
    plugin_manager: Any,
    adapter_registry: Any | None = None,
) -> Callable[[], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint() -> dict[str, Any]:
        mcp_snapshot = await asyncio.to_thread(mcp_manager.snapshot)
        plugin_snapshot = await asyncio.to_thread(plugin_manager.snapshot)
        return build_connector_registry_snapshot(
            mcp_snapshot=mcp_snapshot,
            plugin_snapshot=plugin_snapshot,
            adapter_registry=adapter_registry,
        )

    return _endpoint


def build_disable_connector_endpoint(
    *,
    mcp_manager: Any,
    plugin_manager: Any,
    adapter_registry: Any | None = None,
) -> Callable[[str], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(connector_id: str) -> dict[str, Any]:
        prefix, _, name = connector_id.partition(":")
        if adapter_registry is not None and connector_id in {"telegram", "discord", "qq", "wechat"}:
            connector = await asyncio.to_thread(adapter_registry.disable, connector_id)
            if connector is None:
                return {"ok": False, "connector": None, "error": "connector is not installed or cannot be disabled"}
            if connector.get("state") == "disabled":
                activity_logger.info("Connector %s disabled", connector_id)
            return {"ok": connector.get("state") == "disabled", "connector": connector}
        if not name or prefix not in {"mcp", "plugin"}:
            return {"ok": False, "connector": None, "error": "connector is not installed or cannot be disabled"}
        if prefix == "mcp":
            result = await asyncio.to_thread(mcp_manager.set_enabled, name, False)
            if result is None:
                return {"ok": False, "connector": None, "error": "connector not found"}
            await mcp_manager.refresh_one(name, timeout_seconds=3.0)
        else:
            result = await plugin_manager.set_enabled(name, False)
            if result is None:
                return {"ok": False, "connector": None, "error": "connector not found"}
        snapshot = await asyncio.to_thread(mcp_manager.snapshot)
        plugin_snapshot = await asyncio.to_thread(plugin_manager.snapshot)
        registry = build_connector_registry_snapshot(
            mcp_snapshot=snapshot,
            plugin_snapshot=plugin_snapshot,
            adapter_registry=adapter_registry,
        )
        connector = next((item for item in registry["connectors"] if item["id"] == connector_id), None)
        return {"ok": connector is not None and connector["state"] == "disabled", "connector": connector}

    return _endpoint
