"""Stdio transport methods for MCPManager.

The host owns launch policy, environment filtering, session state, protocol and
request timeout settings, telemetry, and safe diagnostics.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from pathlib import Path
from typing import Any

from ..tools.mcp_bridge import MCPToolError
from .mcp_config import MCPServerConfig


class StdioMixin:
    """Use the host manager's state and overridable transport methods."""

    async def _fetch_stdio_inventory(self, server: MCPServerConfig) -> dict[str, Any]:
        session = await self._get_or_create_stdio_session(server)
        if session.get("protocol") != "mcp-jsonrpc":
            raise MCPToolError(
                "legacy stdio protocol is unsupported; migrate the server to MCP JSON-RPC stdio"
            )

        async with session["lock"]:
            tools_result = await self._stdio_jsonrpc_request_locked(session, "tools/list", {}, timeout=8.0)
            resources_result = await self._stdio_optional_list_locked(session, "resources/list")
            prompts_result = await self._stdio_optional_list_locked(session, "prompts/list")

        return self._inventory_from_manifest({
            "tools": tools_result.get("tools") if isinstance(tools_result, dict) else [],
            "resources": resources_result.get("resources") if isinstance(resources_result, dict) else [],
            "prompts": prompts_result.get("prompts") if isinstance(prompts_result, dict) else [],
        })

    async def _stdio_optional_list_locked(self, session: dict[str, Any], method: str) -> dict[str, Any]:
        try:
            result = await self._stdio_jsonrpc_request_locked(session, method, {}, timeout=5.0)
            return result if isinstance(result, dict) else {}
        except MCPToolError:
            return {}

    async def _stdio_jsonrpc_request_locked(
        self,
        session: dict[str, Any],
        method: str,
        params: dict[str, Any] | None = None,
        *,
        timeout: float = 15.0,
    ) -> dict[str, Any]:
        request_id = f"yuizaki_{uuid.uuid4().hex[:10]}"
        process = session["process"]
        stdin = process.stdin
        stdout = process.stdout
        if stdin is None or stdout is None:
            raise MCPToolError("stdio MCP pipes are unavailable")

        payload = {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": method,
            "params": params or {},
        }
        stdin.write((json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8"))
        await stdin.drain()

        while True:
            line = await self._stdio_readline(process, timeout=timeout)
            try:
                data = json.loads(line.decode("utf-8", errors="ignore").strip() or "{}")
            except (ValueError, TypeError):
                raise MCPToolError("mcp_error:invalid_json") from None

            if not isinstance(data, dict):
                continue
            if "ok" in data and "jsonrpc" not in data:
                raise MCPToolError("legacy stdio MCP protocol detected")
            if str(data.get("id") or "") != request_id:
                continue
            if data.get("error"):
                raise MCPToolError("mcp_error:jsonrpc_error")
            result = data.get("result")
            return result if isinstance(result, dict) else {"value": result}

    async def _stdio_notification_locked(self, session: dict[str, Any], method: str, params: dict[str, Any] | None = None) -> None:
        process = session["process"]
        stdin = process.stdin
        if stdin is None:
            raise MCPToolError("stdio MCP stdin is unavailable")
        payload = {
            "jsonrpc": "2.0",
            "method": method,
            "params": params or {},
        }
        stdin.write((json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8"))
        await stdin.drain()

    async def _stdio_readline(self, process: Any, *, timeout: float) -> bytes:
        stdout = process.stdout
        if stdout is None:
            raise MCPToolError("stdio MCP stdout is unavailable")
        try:
            line = await asyncio.wait_for(stdout.readline(), timeout=timeout)
        except TimeoutError as exc:
            raise MCPToolError("stdio MCP response timed out") from exc
        if line:
            return line
        raise MCPToolError("mcp_error:stdio_process_exit")

    def _format_stdio_tool_result(self, result: dict[str, Any]) -> str:
        if result.get("isError"):
            raise MCPToolError("mcp_error:tool_error")
        structured = result.get("structuredContent")
        content = result.get("content")
        parts: list[str] = []
        if isinstance(content, list):
            for item in content:
                if not isinstance(item, dict):
                    parts.append(str(item))
                    continue
                if item.get("type") == "text":
                    parts.append(str(item.get("text") or ""))
                elif item.get("type") == "resource":
                    parts.append(json.dumps(item.get("resource"), ensure_ascii=False))
                else:
                    parts.append(json.dumps(item, ensure_ascii=False))
        if structured is not None:
            parts.append(json.dumps(structured, ensure_ascii=False))
        output = "\n".join(part for part in parts if part)
        return output or json.dumps(result, ensure_ascii=False)

    async def _call_stdio_tool(self, server: MCPServerConfig, tool_name: str, args: dict[str, Any]) -> str:
        if not server.command:
            raise MCPToolError("MCP stdio transport missing command")
        session = await self._get_or_create_stdio_session(server)
        process = session["process"]
        if session.get("protocol") == "mcp-jsonrpc":
            async with session["lock"]:
                result = await self._stdio_jsonrpc_request_locked(
                    session,
                    "tools/call",
                    {"name": tool_name, "arguments": args},
                    timeout=self._mcp_tool_timeout_seconds,
                )
            return self._format_stdio_tool_result(result)

        payload = json.dumps({"name": tool_name, "args": args}, ensure_ascii=False) + "\n"
        async with session["lock"]:
            stdin = process.stdin
            stdout = process.stdout
            if stdin is None or stdout is None:
                raise MCPToolError("stdio MCP pipes are unavailable")
            stdin.write(payload.encode("utf-8"))
            await stdin.drain()
            try:
                line = await self._stdio_readline(process, timeout=self._mcp_tool_timeout_seconds)
            except MCPToolError:
                if self._stdio_sessions.get(server.name) is session:
                    self._stdio_sessions.pop(server.name, None)
                await self._close_stdio_session(session)
                raise
        if process.returncode not in {None}:
            if self._stdio_sessions.get(server.name) is session:
                self._stdio_sessions.pop(server.name, None)
            raise MCPToolError("mcp_error:stdio_process_exit")
        try:
            data = json.loads(line.decode("utf-8", errors="ignore").strip() or "{}")
        except (ValueError, TypeError):
            raise MCPToolError("mcp_error:invalid_json") from None
        if not data.get("ok", False):
            raise MCPToolError("mcp_error:legacy_tool_error")
        return str(data.get("output", ""))

    async def _get_or_create_stdio_session(self, server: MCPServerConfig) -> dict[str, Any]:
        existing_session = self._stdio_sessions.get(server.name)
        process = existing_session.get("process") if existing_session else None
        if existing_session and process is not None and process.returncode is None:
            return existing_session

        if not server.command:
            raise MCPToolError(f"stdio MCP command missing for server {server.name}")
        if not self._stdio_launch_allowed(server):
            raise MCPToolError("Custom stdio MCP launch is disabled; install a preset or set YUIZAKI_ALLOW_CUSTOM_MCP_STDIO=true")

        cwd = str(Path(__file__).resolve().parents[3] / "node-mcp") if server.command == "node" else None
        process_env = self._stdio_process_env(server)
        process = await asyncio.create_subprocess_exec(
            server.command,
            *(server.args or []),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=cwd,
            env=process_env,
        )
        session: dict[str, Any] = {
            "session_id": f"stdio_{uuid.uuid4().hex[:8]}",
            "server_name": server.name,
            "process": process,
            "lock": asyncio.Lock(),
            "protocol": "legacy",
        }
        try:
            async with session["lock"]:
                initialize_result = await self._stdio_jsonrpc_request_locked(
                    session,
                    "initialize",
                    {
                        "protocolVersion": self._stdio_protocol_version,
                        "capabilities": {
                            "tools": {},
                            "resources": {},
                            "prompts": {},
                        },
                        "clientInfo": {
                            "name": "yuizaki",
                            "version": "0.1.0",
                        },
                    },
                    timeout=8.0,
                )
                await self._stdio_notification_locked(session, "notifications/initialized", {})
            session["protocol"] = "mcp-jsonrpc"
            session["server_info"] = initialize_result.get("serverInfo") if isinstance(initialize_result, dict) else None
        except asyncio.CancelledError:
            # Initialization owns the child until the session is registered.
            try:
                process.kill()
                await asyncio.wait_for(process.wait(), timeout=3.0)
            except (OSError, TimeoutError) as exc:
                self._transport_logger.warning(
                    "Cancelled MCP stdio initialization cleanup failed (%s)",
                    self._safe_exception_code(exc),
                )
            raise
        except Exception as exc:  # noqa: BLE001
            session["protocol"] = "legacy"
            session["initialization_error"] = self._safe_exception_code(exc)
        self._stdio_sessions[server.name] = session
        telemetry = self._ensure_telemetry(server.name)
        telemetry["session_id"] = session["session_id"]
        self._append_history(
            server.name,
            "stdio_connected",
            f"{session['session_id']} ({session['protocol']})",
            status="ok",
            transport="stdio",
            session_id=str(session["session_id"]),
        )
        return session

    async def _close_stdio_session(self, session: dict[str, Any]) -> None:
        process = session.get("process")
        if process is None or process.returncode is not None:
            return
        self._append_history(
            str(session.get("server_name") or "unknown"),
            "stdio_closing",
            str(session.get("session_id") or ""),
            status="closing",
            transport="stdio",
            session_id=str(session.get("session_id") or ""),
        )
        try:
            process.terminate()
            await asyncio.wait_for(process.wait(), timeout=3.0)
        except ProcessLookupError:
            return
        except (OSError, TimeoutError):
            try:
                process.kill()
                await asyncio.wait_for(process.wait(), timeout=3.0)
            except ProcessLookupError:
                return
            except (OSError, TimeoutError) as exc:
                self._transport_logger.warning(
                    "MCP stdio session cleanup failed (%s)",
                    self._safe_exception_code(exc),
                )
