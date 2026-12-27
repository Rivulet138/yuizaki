"""Server health checks, refresh and transport shutdown."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

import httpx

from .mcp_config import MCPServerConfig

if TYPE_CHECKING:
    from .mcp_manager import MCPManager
else:
    MCPManager = Any


def disabled_status(self: MCPManager, server: MCPServerConfig) -> dict[str, Any]:
    telemetry = self._ensure_telemetry(server.name)
    return {"enabled": False, "ok": False, "message": "disabled", "transport": server.transport, "connected": False, **self._empty_inventory(), **telemetry}


def unsupported_status(self: MCPManager, server: MCPServerConfig) -> dict[str, Any]:
    telemetry = self._ensure_telemetry(server.name)
    return {"enabled": True, "ok": False, "message": f"unsupported transport: {server.transport}", "transport": server.transport, "connected": False, **self._empty_inventory(), **telemetry}


def timeout_status(self: MCPManager, server: MCPServerConfig, timeout_seconds: float) -> dict[str, Any]:
    telemetry = self._ensure_telemetry(server.name)
    message = f"status refresh timed out after {timeout_seconds:.1f}s"
    telemetry["last_error"] = message
    return {"enabled": True, "ok": False, "message": message, "transport": server.transport, "connected": False, **self._empty_inventory(message), **telemetry}


async def fetch_http_inventory(self: MCPManager, server: MCPServerConfig, client: httpx.AsyncClient) -> dict[str, Any]:
    try:
        headers = self._request_headers(server)
        if headers:
            resp = await client.get(f"{server.base_url.rstrip('/')}/manifest", headers=headers)
        else:
            resp = await client.get(f"{server.base_url.rstrip('/')}/manifest")
        resp.raise_for_status()
        return self._inventory_from_manifest(resp.json())
    except Exception as exc:  # noqa: BLE001 - redact transport failures
        return self._empty_inventory(self._safe_exception_code(exc))


async def check_server_status(self: MCPManager, server: MCPServerConfig) -> dict[str, Any]:
    from . import mcp_manager

    telemetry = self._ensure_telemetry(server.name)
    if server.transport == "http":
        try:
            async with mcp_manager.httpx.AsyncClient(timeout=5.0) as client:
                headers = self._request_headers(server)
                if headers:
                    resp = await client.get(f"{server.base_url}/health", headers=headers)
                else:
                    resp = await client.get(f"{server.base_url}/health")
                inventory = await self._fetch_http_inventory(server, client) if resp.is_success else self._empty_inventory()
            return {"enabled": True, "ok": resp.is_success, "status_code": resp.status_code, "transport": server.transport, "connected": resp.is_success, **inventory, **telemetry}
        except Exception as exc:  # noqa: BLE001 - redact transport failures
            code = self._safe_exception_code(exc)
            telemetry["last_error"] = code
            return {"enabled": True, "ok": False, "message": code, "transport": server.transport, "connected": False, **self._empty_inventory(), **telemetry}

    if server.transport == "stdio":
        if not server.command:
            return {"enabled": True, "ok": False, "message": "missing stdio command", "transport": server.transport, "connected": False, **self._empty_inventory(), **telemetry}
        try:
            inventory = await self._fetch_stdio_inventory(server)
            existing = self._stdio_sessions.get(server.name)
            running = bool(existing and existing.get("process") and existing["process"].returncode is None)
            protocol = str((existing or {}).get("protocol") or "legacy")
            return {
                "enabled": True,
                "ok": True,
                "message": f"stdio {protocol} connected" if running else "stdio configured",
                "transport": server.transport,
                "connected": running,
                **inventory,
                **telemetry,
            }
        except Exception as exc:  # noqa: BLE001 - redact transport failures
            code = self._safe_exception_code(exc)
            telemetry["last_error"] = code
            return {"enabled": True, "ok": False, "message": code, "transport": server.transport, "connected": False, **self._empty_inventory(code), **telemetry}

    if server.transport == "sse":
        try:
            async with mcp_manager.httpx.AsyncClient(timeout=5.0) as client:
                headers = self._request_headers(server)
                if headers:
                    resp = await client.get(f"{server.base_url}/health", headers=headers)
                else:
                    resp = await client.get(f"{server.base_url}/health")
                inventory = await self._fetch_http_inventory(server, client) if resp.is_success else self._empty_inventory()
            existing = self._sse_sessions.get(server.name)
            connected = bool(existing and existing.get("task") and not existing["task"].done())
            pending_requests = len(existing.get("pending", {})) if existing else 0
            return {"enabled": True, "ok": resp.is_success, "status_code": resp.status_code, "transport": server.transport, "message": "sse connected" if connected else None, "connected": connected, "pending_requests": pending_requests, **inventory, **telemetry}
        except Exception as exc:  # noqa: BLE001 - redact transport failures
            code = self._safe_exception_code(exc)
            telemetry["last_error"] = code
            return {"enabled": True, "ok": False, "message": code, "transport": server.transport, "connected": False, **self._empty_inventory(), **telemetry}

    if server.transport == "streamable_http":
        try:
            await self._ensure_streamable_http_session(server)
            inventory = await self._fetch_streamable_http_inventory(server)
            session = self._streamable_http_sessions.get(server.name) or {}
            telemetry["session_id"] = session.get("session_id")
            return {
                "enabled": True,
                "ok": True,
                "message": "streamable http connected",
                "transport": server.transport,
                "connected": True,
                **inventory,
                **telemetry,
            }
        except Exception as exc:  # noqa: BLE001 - redact transport failures
            code = self._safe_exception_code(exc)
            telemetry["last_error"] = code
            return {"enabled": True, "ok": False, "message": code, "transport": server.transport, "connected": False, **self._empty_inventory(code), **telemetry}

    return {"enabled": True, "ok": False, "message": f"unsupported transport: {server.transport}", "transport": server.transport, "connected": False, **self._empty_inventory(), **telemetry}


async def refresh_server_status(self: MCPManager, name: str, server: MCPServerConfig, timeout_seconds: float | None = None) -> tuple[str, dict[str, Any]]:
    from . import mcp_manager

    if not server.enabled:
        return name, self._disabled_status(server)
    if server.transport not in {"http", "stdio", "sse", "streamable_http"}:
        return name, self._unsupported_status(server)
    try:
        if timeout_seconds is None:
            return name, await self._check_server_status(server)
        return name, await asyncio.wait_for(self._check_server_status(server), timeout=timeout_seconds)
    except TimeoutError:
        return name, self._timeout_status(server, timeout_seconds or mcp_manager.MCP_STATUS_REFRESH_TIMEOUT_SECONDS)


async def refresh_status(self: MCPManager, timeout_seconds: float | None = None) -> None:
    await asyncio.to_thread(self._ensure_store_ready)
    results = await asyncio.gather(*[
        self._refresh_server_status(name, server, timeout_seconds)
        for name, server in self.servers.items()
    ])
    for name, status in results:
        self.status[name] = status
        self._sync_server_tools(name)


async def refresh_one(self: MCPManager, name: str, timeout_seconds: float | None = None) -> dict[str, Any] | None:
    await asyncio.to_thread(self._ensure_store_ready)
    server = self.servers.get(name)
    if server is None:
        return None
    _, status = await self._refresh_server_status(name, server, timeout_seconds)
    self.status[name] = status
    self._sync_server_tools(name)
    return self.status[name]


async def shutdown(self: MCPManager) -> None:
    sessions = list(self._stdio_sessions.values())
    self._stdio_sessions.clear()
    for session in sessions:
        await self._close_stdio_session(session)
    sse_sessions = list(self._sse_sessions.values())
    self._sse_sessions.clear()
    for session in sse_sessions:
        await self._close_sse_session(session)
    self._streamable_http_sessions.clear()
