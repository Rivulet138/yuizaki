"""Streamable HTTP transport methods for MCPManager.

The manager owns session state, request headers, history, inventory normalization,
and the protocol version. This mixin leaves storage and credentials to the host.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import httpx

from ..tools.mcp_bridge import MCPToolError
from .mcp_config import MCPServerConfig


class StreamableHTTPMixin:
    """Use the host manager's state and overridable transport methods."""

    async def _ensure_streamable_http_session(self, server: MCPServerConfig) -> dict[str, Any]:
        session = self._streamable_http_sessions.get(server.name)
        if session is not None:
            return session
        result, session_id = await self._streamable_http_raw_request(
            server,
            "initialize",
            {
                "protocolVersion": self._streamable_http_protocol_version,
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
            session_id=None,
            timeout=12.0,
        )
        session = {
            "session_id": session_id or f"http_{uuid.uuid4().hex[:8]}",
            "protocol": "streamable_http",
            "server_info": result.get("serverInfo") if isinstance(result, dict) else None,
            "mcp_session_id": session_id,
        }
        self._streamable_http_sessions[server.name] = session
        await self._streamable_http_notification(server, "notifications/initialized", {}, session_id=session_id)
        self._append_history(
            server.name,
            "streamable_http_connected",
            str(session["session_id"]),
            status="ok",
            transport="streamable_http",
            session_id=str(session["session_id"]),
        )
        return session

    async def _fetch_streamable_http_inventory(self, server: MCPServerConfig) -> dict[str, Any]:
        tools_result = await self._streamable_http_request(server, "tools/list", {}, timeout=8.0)
        resources_result = await self._streamable_http_optional_list(server, "resources/list")
        prompts_result = await self._streamable_http_optional_list(server, "prompts/list")
        return self._inventory_from_manifest({
            "tools": tools_result.get("tools") if isinstance(tools_result, dict) else [],
            "resources": resources_result.get("resources") if isinstance(resources_result, dict) else [],
            "prompts": prompts_result.get("prompts") if isinstance(prompts_result, dict) else [],
        })

    async def _streamable_http_optional_list(self, server: MCPServerConfig, method: str) -> dict[str, Any]:
        try:
            result = await self._streamable_http_request(server, method, {}, timeout=5.0)
            return result if isinstance(result, dict) else {}
        except MCPToolError:
            return {}

    async def _streamable_http_request(
        self,
        server: MCPServerConfig,
        method: str,
        params: dict[str, Any] | None = None,
        *,
        timeout: float = 15.0,
    ) -> dict[str, Any]:
        session = await self._ensure_streamable_http_session(server)
        result, session_id = await self._streamable_http_raw_request(
            server,
            method,
            params or {},
            session_id=session.get("mcp_session_id"),
            timeout=timeout,
        )
        if session_id:
            session["mcp_session_id"] = session_id
        return result

    async def _streamable_http_raw_request(
        self,
        server: MCPServerConfig,
        method: str,
        params: dict[str, Any] | None,
        *,
        session_id: str | None,
        timeout: float,
    ) -> tuple[dict[str, Any], str | None]:
        request_id = f"yuizaki_{uuid.uuid4().hex[:10]}"
        headers = self._request_headers(server, {
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
            "MCP-Protocol-Version": self._streamable_http_protocol_version,
        })
        if session_id:
            headers["Mcp-Session-Id"] = session_id
        payload = {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": method,
            "params": params or {},
        }
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(server.base_url, json=payload, headers=headers)
        response.raise_for_status()
        next_session_id = response.headers.get("Mcp-Session-Id") or response.headers.get("mcp-session-id") or session_id
        data = self._parse_streamable_http_response(response, request_id)
        if data.get("error"):
            raise MCPToolError("mcp_error:jsonrpc_error")
        result = data.get("result")
        return (result if isinstance(result, dict) else {"value": result}), next_session_id

    async def _streamable_http_notification(
        self,
        server: MCPServerConfig,
        method: str,
        params: dict[str, Any] | None,
        *,
        session_id: str | None,
    ) -> None:
        headers = self._request_headers(server, {
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
            "MCP-Protocol-Version": self._streamable_http_protocol_version,
        })
        if session_id:
            headers["Mcp-Session-Id"] = session_id
        payload = {
            "jsonrpc": "2.0",
            "method": method,
            "params": params or {},
        }
        async with httpx.AsyncClient(timeout=8.0) as client:
            response = await client.post(server.base_url, json=payload, headers=headers)
        if response.status_code not in {200, 202, 204}:
            response.raise_for_status()

    def _parse_streamable_http_response(self, response: httpx.Response, request_id: str) -> dict[str, Any]:
        content_type = response.headers.get("content-type", "").lower()
        if "text/event-stream" in content_type:
            for raw_line in response.text.splitlines():
                line = raw_line.strip()
                if not line.startswith("data:"):
                    continue
                payload = line.split(":", 1)[1].strip()
                if not payload:
                    continue
                data = json.loads(payload)
                if str(data.get("id") or "") == request_id:
                    return data
            raise MCPToolError("streamable HTTP MCP response did not include the matching JSON-RPC id")
        data = response.json()
        if isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and str(item.get("id") or "") == request_id:
                    return item
            raise MCPToolError("streamable HTTP MCP batch response did not include the matching JSON-RPC id")
        if not isinstance(data, dict):
            raise MCPToolError("streamable HTTP MCP response is not a JSON object")
        return data
