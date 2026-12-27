"""Tool registration, availability and transport dispatch."""

from __future__ import annotations

import asyncio
import re
from typing import TYPE_CHECKING, Any

from ..tools.mcp_bridge import MCPToolError
from .tool_registry import ToolDefinition, ToolRegistry
from .tool_result import ToolResultEnvelope

if TYPE_CHECKING:
    from .mcp_manager import MCPManager
else:
    MCPManager = Any


async def call_tool(self: MCPManager, server_name: str, tool_name: str, args: dict[str, Any]) -> str:
    from . import mcp_manager

    await asyncio.to_thread(self._ensure_store_ready)
    server = self.servers.get(server_name)
    if server is None:
        raise MCPToolError(f"Unknown MCP server: {server_name}")
    if not server.enabled:
        raise MCPToolError(f"MCP server '{server_name}' is disabled")
    telemetry = self._ensure_telemetry(server_name)
    telemetry["total_calls"] += 1
    request_id = f"mcp_call_{mcp_manager.uuid.uuid4().hex[:10]}"
    started_at = mcp_manager.perf_counter()
    args_keys = sorted(str(key) for key in args)
    self._append_history(
        server_name,
        "tool_call_started",
        f"{tool_name} via {server.transport}",
        status="started",
        tool=tool_name,
        request_id=request_id,
        args_keys=args_keys,
    )
    if server.transport == "http":
        try:
            headers = self._request_headers(server)
            if headers:
                output = await mcp_manager.call_http_mcp_tool(server.base_url, tool_name, args, headers=headers)
            else:
                output = await mcp_manager.call_http_mcp_tool(server.base_url, tool_name, args)
            self._append_history(
                server_name,
                "tool_call_succeeded",
                f"{tool_name} completed",
                status="ok",
                tool=tool_name,
                request_id=request_id,
                duration_ms=int((mcp_manager.perf_counter() - started_at) * 1000),
                args_keys=args_keys,
                output_chars=len(output),
            )
            return output
        except Exception as exc:  # noqa: BLE001 - redact transport failures
            telemetry["total_failures"] += 1
            telemetry["last_error"] = self._safe_exception_code(exc)
            self._append_history(
                server_name,
                "tool_call_failed",
                f"{tool_name} failed",
                status="error",
                tool=tool_name,
                request_id=request_id,
                duration_ms=int((mcp_manager.perf_counter() - started_at) * 1000),
                error=self._safe_exception_code(exc),
                args_keys=args_keys,
            )
            raise MCPToolError(self._safe_exception_code(exc)) from None
    if server.transport == "stdio":
        try:
            output = await self._call_stdio_tool(server, tool_name, args)
            self._append_history(
                server_name,
                "tool_call_succeeded",
                f"{tool_name} completed",
                status="ok",
                tool=tool_name,
                request_id=request_id,
                duration_ms=int((mcp_manager.perf_counter() - started_at) * 1000),
                args_keys=args_keys,
                output_chars=len(output),
            )
            return output
        except Exception as exc:  # noqa: BLE001 - redact transport failures
            telemetry["total_failures"] += 1
            telemetry["last_error"] = self._safe_exception_code(exc)
            self._append_history(
                server_name,
                "tool_call_failed",
                f"{tool_name} failed",
                status="error",
                tool=tool_name,
                request_id=request_id,
                duration_ms=int((mcp_manager.perf_counter() - started_at) * 1000),
                error=self._safe_exception_code(exc),
                args_keys=args_keys,
            )
            raise MCPToolError(self._safe_exception_code(exc)) from None
    if server.transport == "sse":
        try:
            output = await self._call_sse_tool(server, tool_name, args, request_id, args_keys)
            self._append_history(
                server_name,
                "tool_call_succeeded",
                f"{tool_name} completed",
                status="ok",
                tool=tool_name,
                request_id=request_id,
                duration_ms=int((mcp_manager.perf_counter() - started_at) * 1000),
                args_keys=args_keys,
                output_chars=len(output),
            )
            return output
        except Exception as exc:  # noqa: BLE001 - redact transport failures
            telemetry["total_failures"] += 1
            telemetry["last_error"] = self._safe_exception_code(exc)
            self._append_history(
                server_name,
                "tool_call_failed",
                f"{tool_name} failed",
                status="error",
                tool=tool_name,
                request_id=request_id,
                duration_ms=int((mcp_manager.perf_counter() - started_at) * 1000),
                error=self._safe_exception_code(exc),
                args_keys=args_keys,
            )
            raise MCPToolError(self._safe_exception_code(exc)) from None
    if server.transport == "streamable_http":
        try:
            result = await self._streamable_http_request(server, "tools/call", {"name": tool_name, "arguments": args}, timeout=mcp_manager.SSE_TOOL_TIMEOUT_SECONDS)
            output = self._format_stdio_tool_result(result)
            self._append_history(
                server_name,
                "tool_call_succeeded",
                f"{tool_name} completed",
                status="ok",
                tool=tool_name,
                request_id=request_id,
                duration_ms=int((mcp_manager.perf_counter() - started_at) * 1000),
                args_keys=args_keys,
                output_chars=len(output),
            )
            return output
        except Exception as exc:  # noqa: BLE001 - redact transport failures
            telemetry["total_failures"] += 1
            telemetry["last_error"] = self._safe_exception_code(exc)
            self._append_history(
                server_name,
                "tool_call_failed",
                f"{tool_name} failed",
                status="error",
                tool=tool_name,
                request_id=request_id,
                duration_ms=int((mcp_manager.perf_counter() - started_at) * 1000),
                error=self._safe_exception_code(exc),
                args_keys=args_keys,
            )
            raise MCPToolError(self._safe_exception_code(exc)) from None
    raise MCPToolError(f"Unsupported MCP transport: {server.transport}")


def safe_tool_segment(self: MCPManager, value: str) -> str:
    segment = re.sub(r"[^A-Za-z0-9_]+", "_", value).strip("_")
    return segment or "tool"


def registered_mcp_tool_name(self: MCPManager, server_name: str, remote_tool_name: str) -> str:
    return f"mcp_{self._safe_tool_segment(server_name)}_{self._safe_tool_segment(remote_tool_name)}"


def unregister_dynamic_tools(self: MCPManager, server_name: str) -> None:
    registry = self._registry
    if registry is None:
        return
    for tool_name in self._registered_dynamic_tools_by_server.pop(server_name, set()):
        registry.unregister(tool_name)


def is_server_tool_available(self: MCPManager, server_name: str, remote_tool_name: str) -> bool:
    server = self.servers.get(server_name)
    status = self.status.get(server_name)
    if server is None or status is None or not server.enabled or not status.get("ok"):
        return False
    return any(
        item.name == remote_tool_name
        for item in self._coerce_inventory_items(status.get("tools"))
    )


def sync_server_tools(self: MCPManager, server_name: str) -> None:
    registry = self._registry
    if registry is None:
        return
    self._unregister_dynamic_tools(server_name)
    server = self.servers.get(server_name)
    status = self.status.get(server_name)
    if server is None or status is None or not server.enabled or not status.get("ok"):
        return

    registered: set[str] = set()
    for item in self._coerce_inventory_items(status.get("tools")):
        remote_tool_name = item.name
        registered_name = self._registered_mcp_tool_name(server_name, remote_tool_name)

        async def _mcp_tool_handler(args: dict[str, Any], *, _server_name: str = server_name, _remote_tool_name: str = remote_tool_name, _registered_name: str = registered_name) -> ToolResultEnvelope:
            output = await self.call_tool(_server_name, _remote_tool_name, args)
            return ToolResultEnvelope(
                success=True,
                content=output,
                source="mcp",
                tool_name=_registered_name,
                data={
                    "server": _server_name,
                    "remote_tool": _remote_tool_name,
                },
            )

        registry.register(
            ToolDefinition(
                name=registered_name,
                description=f"{item.description or remote_tool_name} (MCP: {server_name}/{remote_tool_name})",
                source="mcp",
                parameters=item.input_schema or {"type": "object", "properties": {}},
                handler=_mcp_tool_handler,
                effect_kind="unknown",
                risk_level="medium",
                # A remote manifest cannot attest to its own side effects.
                # Server enablement permits discovery, while each invocation
                # requires a fresh user decision for its actual arguments.
                require_confirm=True,
                allow_remembered_decision=False,
                tags=["mcp", f"mcp-server:{server_name}", f"mcp-tool:{remote_tool_name}", "contrib:capability"],
                scopes=[f"mcp:{server_name}", f"mcp:{server_name}:{remote_tool_name}"],
            ),
            availability_check=lambda _server_name=server_name, _remote_tool_name=remote_tool_name: (
                self._is_server_tool_available(_server_name, _remote_tool_name)
            ),
        )
        registered.add(registered_name)
    if registered:
        self._registered_dynamic_tools_by_server[server_name] = registered


def register_tools(self: MCPManager, registry: ToolRegistry) -> None:
    self._registry = registry
    self._ensure_store_ready()

    async def _browser_open_page(args: dict[str, Any]) -> ToolResultEnvelope:
        output = await self.call_tool("playwright", "browser.open_page", args)
        return ToolResultEnvelope(
            success=True,
            content=output,
            source="mcp",
            tool_name="browser.open_page",
        )

    registry.register(
        ToolDefinition(
            name="browser.open_page",
            description="通过 Playwright MCP 服务打开浏览器页面。",
            source="mcp",
            parameters={"type": "object", "properties": {"url": {"type": "string"}}, "required": ["url"]},
            handler=_browser_open_page,
            effect_kind="write",
            risk_level="medium",
            require_confirm=True,
            allow_remembered_decision=False,
            tags=["mcp", "browser", "playwright"],
            scopes=["mcp:playwright", "browser:open_page"],
        ),
        availability_check=lambda: self._is_server_tool_available("playwright", "browser.open_page"),
    )
    for server_name in list(self.status.keys()):
        self._sync_server_tools(server_name)
