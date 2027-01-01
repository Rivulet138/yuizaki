"""SSE transport methods for MCPManager.

The host owns session state, headers, request timeout settings, telemetry, and
safe diagnostics. This mixin owns listener and pending-request lifecycles.
"""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from typing import Any

import httpx

from ..tools.mcp_bridge import MCPToolError
from .mcp_config import MCPServerConfig

logger = logging.getLogger("yuizaki.mcp.sse")

SSE_READY_TIMEOUT_SECONDS = 10.0


class SSEMixin:
    """Use the host manager's state and overridable transport methods."""

    async def _call_sse_tool(self, server: MCPServerConfig, tool_name: str, args: dict[str, Any], request_id: str, args_keys: list[str]) -> str:
        session = await self._get_or_create_sse_session(server)
        future = asyncio.get_running_loop().create_future()
        session["pending"][request_id] = {
            "future": future,
            "created_at": asyncio.get_running_loop().time(),
        }
        self._append_history(
            server.name,
            "sse_request_queued",
            f"{tool_name} queued for SSE result",
            status="pending",
            transport="sse",
            tool=tool_name,
            request_id=request_id,
            pending_requests=len(session["pending"]),
            args_keys=args_keys,
        )
        try:
            try:
                async with httpx.AsyncClient(timeout=60.0) as client:
                    headers = self._request_headers(server)
                    if headers:
                        resp = await client.post(
                            f"{server.base_url.rstrip('/')}/tools",
                            json={"name": tool_name, "args": args, "requestId": request_id},
                            headers=headers,
                        )
                    else:
                        resp = await client.post(
                            f"{server.base_url.rstrip('/')}/tools",
                            json={"name": tool_name, "args": args, "requestId": request_id},
                        )
                resp.raise_for_status()
            except Exception as exc:  # noqa: BLE001
                session["pending"].pop(request_id, None)
                self._append_history(
                    server.name,
                    "sse_request_dispatch_failed",
                    f"{tool_name} dispatch failed",
                    status="error",
                    transport="sse",
                    tool=tool_name,
                    request_id=request_id,
                    error=self._safe_exception_code(exc),
                    pending_requests=len(session["pending"]),
                    args_keys=args_keys,
                )
                raise MCPToolError(self._safe_exception_code(exc)) from None
            try:
                data = await asyncio.wait_for(asyncio.shield(future), timeout=self._mcp_tool_timeout_seconds)
            except TimeoutError as exc:
                reason = "MCP SSE request timed out waiting for event"
                raise MCPToolError(reason) from exc
        finally:
            session["pending"].pop(request_id, None)
            if not future.done():
                future.cancel()
            elif not future.cancelled():
                # The listener can fail this future while HTTP dispatch is still in flight.
                future.exception()
        if not data.get("ok", False):
            raise MCPToolError("mcp_error:sse_tool_error")
        return str(data.get("output", ""))

    async def _wait_for_sse_ready(self, server_name: str, session: dict[str, Any], timeout_seconds: float = SSE_READY_TIMEOUT_SECONDS) -> None:
        ready = session.get("ready")
        if not isinstance(ready, asyncio.Event) or ready.is_set():
            return
        try:
            await asyncio.wait_for(ready.wait(), timeout=timeout_seconds)
        except TimeoutError as exc:
            raise MCPToolError(f"MCP SSE session did not become ready for server {server_name}") from exc

    async def _get_or_create_sse_session(self, server: MCPServerConfig) -> dict[str, Any]:
        existing_session = self._sse_sessions.get(server.name)
        task = existing_session.get("task") if existing_session else None
        if existing_session and task is not None and not task.done():
            await self._wait_for_sse_ready(server.name, existing_session)
            return existing_session

        session: dict[str, Any] = {
            "session_id": f"sse_{uuid.uuid4().hex[:8]}",
            "pending": {},
            "stop": asyncio.Event(),
            "ready": asyncio.Event(),
            "backoff_seconds": 1.0,
        }
        task = asyncio.create_task(self._run_sse_listener(server, session), name=f"mcp-sse-listener-{server.name}")
        task.add_done_callback(self._log_transport_task_exception)
        session["task"] = task
        session["server_name"] = server.name
        self._sse_sessions[server.name] = session
        telemetry = self._ensure_telemetry(server.name)
        telemetry["session_id"] = session["session_id"]
        await self._wait_for_sse_ready(server.name, session)
        return session

    async def _run_sse_listener(self, server: MCPServerConfig, session: dict[str, Any]) -> None:
        server_name = server.name
        url = f"{server.base_url.rstrip('/')}/events"
        telemetry = self._ensure_telemetry(server_name)
        try:
            while not session["stop"].is_set():
                try:
                    async with httpx.AsyncClient(timeout=None) as client, client.stream("GET", url, headers=self._request_headers(server, {"Accept": "text/event-stream"})) as response:
                            response.raise_for_status()
                            session["backoff_seconds"] = 1.0
                            event_name = "message"
                            data_lines: list[str] = []
                            async for raw_line in response.aiter_lines():
                                if session["stop"].is_set():
                                    break
                                self._cleanup_stale_pending(session)
                                line = raw_line.strip()
                                if not line:
                                    if data_lines:
                                        payload = "\n".join(data_lines)
                                        if event_name == "ready":
                                            ready = session.get("ready")
                                            if isinstance(ready, asyncio.Event) and not ready.is_set():
                                                ready.set()
                                                self._append_history(
                                                    server_name,
                                                    "sse_connected",
                                                    str(session.get("session_id") or ""),
                                                    status="ok",
                                                    transport="sse",
                                                    session_id=str(session.get("session_id") or ""),
                                                    pending_requests=len(session["pending"]),
                                                )
                                        elif event_name == "tool-result":
                                            try:
                                                parsed = json.loads(payload)
                                                request_id = str(parsed.get("requestId") or "")
                                                pending = session["pending"].get(request_id)
                                                future = pending.get("future") if pending else None
                                                if future and not future.done():
                                                    future.set_result(parsed)
                                            except Exception as exc:  # noqa: BLE001
                                                self._append_history(server_name, "sse_event_parse_failed", "invalid tool-result payload", status="error", transport="sse", error=self._safe_exception_code(exc))
                                    event_name = "message"
                                    data_lines = []
                                    continue
                                if line.startswith("event:"):
                                    event_name = line.split(":", 1)[1].strip() or "message"
                                elif line.startswith("data:"):
                                    data_lines.append(line.split(":", 1)[1].lstrip())
                except Exception as exc:  # noqa: BLE001
                    code = self._safe_exception_code(exc)
                    telemetry["last_error"] = code
                    telemetry["reconnect_count"] += 1
                    self._append_history(server_name, "sse_reconnect", "SSE reconnect failed", status="error", transport="sse", error=code, pending_requests=len(session["pending"]))
                    self._fail_pending(session, f"MCP SSE listener error: {code}", only_stale=False)
                    await asyncio.sleep(session["backoff_seconds"])
                    session["backoff_seconds"] = min(session["backoff_seconds"] * 2, 15.0)
        finally:
            session_id = str(session["session_id"])
            self._append_history(server_name, "sse_closed", "session closed", status="closed", transport="sse", session_id=session_id, pending_requests=len(session["pending"]))
            self._fail_pending(session, "MCP SSE session closed", only_stale=False)
            if telemetry.get("session_id") == session_id:
                telemetry["session_id"] = None
            if self._sse_sessions.get(server_name) is session:
                self._sse_sessions.pop(server_name, None)

    def _cleanup_stale_pending(self, session: dict[str, Any], *, ttl_seconds: float = 65.0) -> None:
        self._fail_pending(session, "MCP SSE request timed out waiting for event", only_stale=True, ttl_seconds=ttl_seconds)

    def _fail_pending(self, session: dict[str, Any], reason: str, *, only_stale: bool, ttl_seconds: float = 65.0) -> None:
        now = asyncio.get_running_loop().time()
        for request_id, pending in list(session["pending"].items()):
            created_at = pending.get("created_at", now)
            if only_stale and (now - created_at) < ttl_seconds:
                continue
            future = pending.get("future")
            if future and not future.done():
                future.set_exception(MCPToolError(reason))
            server_name = session.get("server_name")
            session["pending"].pop(request_id, None)
            if server_name:
                self._append_history(
                    server_name,
                    "pending_failed",
                    reason,
                    status="error",
                    transport="sse",
                    request_id=str(request_id),
                    error=reason,
                    session_id=session.get("session_id"),
                    pending_requests=len(session["pending"]),
                )

    async def _close_sse_session(self, session: dict[str, Any]) -> None:
        session["stop"].set()
        task = session.get("task")
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                closing_task = asyncio.current_task()
                if closing_task is not None and closing_task.cancelling():
                    raise
            except Exception as exc:  # noqa: BLE001
                logger.debug("MCP SSE listener shutdown failed: %s", exc)
