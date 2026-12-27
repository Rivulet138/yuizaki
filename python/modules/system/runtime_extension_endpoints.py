"""MCP, Agent plugin, and imported skill endpoints."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Coroutine
from typing import Any

activity_logger = logging.getLogger("yuizaki.activity")


def build_mcp_state_endpoint(mcp_manager: Any) -> Callable[[], Coroutine[Any, Any, Any]]:
    async def _endpoint() -> Any:
        return await asyncio.to_thread(mcp_manager.snapshot)

    return _endpoint


def build_toggle_mcp_endpoint(mcp_manager: Any) -> Callable[[str, bool], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(server_name: str, enabled: bool) -> dict[str, Any]:
        result = await asyncio.to_thread(mcp_manager.set_enabled, server_name, enabled)
        await mcp_manager.refresh_one(server_name, timeout_seconds=3.0)
        return {"ok": result is not None, "server": result}

    return _endpoint


def build_add_mcp_endpoint(mcp_manager: Any) -> Callable[[str, str, str, bool, str | None, list[str] | None, dict[str, str] | None, dict[str, str] | None], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(
        name: str,
        base_url: str,
        transport: str,
        enabled: bool,
        command: str | None = None,
        args: list[str] | None = None,
        env: dict[str, str] | None = None,
        headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        server = await asyncio.to_thread(mcp_manager.add_server, name, base_url, transport, enabled, command, args, env, headers)
        activity_logger.info("MCP server %s added (%s)", name, "enabled" if enabled else "disabled")
        await mcp_manager.refresh_one(name, timeout_seconds=3.0)
        return {"ok": True, "server": server}

    return _endpoint


def build_install_mcp_preset_endpoint(mcp_manager: Any) -> Callable[[str], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(preset_id: str) -> dict[str, Any]:
        server = await asyncio.to_thread(mcp_manager.install_preset, preset_id)
        if server is None:
            return {"ok": False, "server": None, "error": "unknown_mcp_preset"}
        activity_logger.info("MCP preset %s installed", preset_id)
        await mcp_manager.refresh_one(str(server.get("name") or preset_id), timeout_seconds=3.0)
        return {"ok": True, "server": server}

    return _endpoint


def build_remove_mcp_endpoint(mcp_manager: Any) -> Callable[[str], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(server_name: str) -> dict[str, Any]:
        ok = await asyncio.to_thread(mcp_manager.remove_server, server_name)
        if ok:
            activity_logger.info("MCP server %s removed", server_name)
        return {"ok": ok}

    return _endpoint


def build_refresh_mcp_endpoint(mcp_manager: Any) -> Callable[[str], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(server_name: str) -> dict[str, Any]:
        status = await mcp_manager.refresh_one(server_name, timeout_seconds=3.0)
        return {"ok": status is not None, "status": status}

    return _endpoint


def build_agent_plugin_state_endpoint(plugin_manager: Any) -> Callable[[], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint() -> dict[str, Any]:
        return await asyncio.to_thread(plugin_manager.snapshot)

    return _endpoint


def build_toggle_agent_plugin_endpoint(plugin_manager: Any) -> Callable[[str, bool], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(plugin_id: str, enabled: bool) -> dict[str, Any]:
        try:
            state = await plugin_manager.set_enabled(plugin_id, enabled)
            return {"ok": state is not None, "plugin": state}
        except Exception as exc:  # noqa: BLE001 - return plugin failures to the management UI.
            return {"ok": False, "plugin": None, "error": str(exc) or type(exc).__name__}

    return _endpoint


def build_agent_plugin_lifecycle_endpoint(plugin_manager: Any) -> Callable[[str, str], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(plugin_id: str, action: str) -> dict[str, Any]:
        if action not in {"reload", "unload"}:
            return {"ok": False, "plugin": None, "error": "不支持的插件操作"}
        try:
            state = await getattr(plugin_manager, action)(plugin_id)
            return {"ok": state is not None, "plugin": state}
        except Exception as exc:  # noqa: BLE001 - return plugin failures to the management UI.
            return {"ok": False, "plugin": None, "error": str(exc) or type(exc).__name__}

    return _endpoint


def build_update_agent_plugin_config_endpoint(plugin_manager: Any) -> Callable[[str, dict[str, Any]], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(plugin_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            state = await plugin_manager.update_config(plugin_id, payload)
            return {"ok": state is not None, "plugin": state}
        except Exception as exc:  # noqa: BLE001 - return plugin failures to the management UI.
            return {"ok": False, "plugin": None, "error": str(exc) or type(exc).__name__}

    return _endpoint


def build_imported_skills_state_endpoint(skill_store: Any) -> Callable[[], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint() -> dict[str, Any]:
        return await asyncio.to_thread(skill_store.snapshot)

    return _endpoint


def build_save_imported_skills_endpoint(skill_store: Any) -> Callable[[list[dict[str, Any]]], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(items: list[dict[str, Any]]) -> dict[str, Any]:
        result = await asyncio.to_thread(skill_store.replace, items)
        activity_logger.info("Imported skills updated (%d items)", len(result.get("items", [])))
        return result

    return _endpoint


def build_remove_imported_skills_endpoint(skill_store: Any) -> Callable[[list[str]], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(skill_ids: list[str]) -> dict[str, Any]:
        result = await asyncio.to_thread(skill_store.remove_many, skill_ids)
        if result.get("removed"):
            activity_logger.info("Imported skills removed (%d items)", result["removed"])
        return result

    return _endpoint
