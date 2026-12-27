"""Public server state and bounded diagnostic history."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from .mcp_config import MCPServerConfig
from .models import (
    MCPHistoryEntry,
    MCPServerConfigSnapshot,
    MCPServerStatusSnapshot,
    MCPSnapshot,
)

if TYPE_CHECKING:
    from .mcp_manager import MCPManager
else:
    MCPManager = Any


def server_public_payload(self: MCPManager, server: MCPServerConfig) -> dict[str, Any]:
    data = dict(server.__dict__)
    data["base_url"] = server.public_base_url
    data.pop("env", None)
    data.pop("headers", None)
    data["env_keys"] = sorted((server.env or {}).keys())
    data["header_keys"] = sorted((server.headers or {}).keys())
    return data


def ensure_telemetry(self: MCPManager, name: str) -> dict[str, Any]:
    if name not in self._telemetry:
        self._telemetry[name] = {
            "total_calls": 0,
            "total_failures": 0,
            "reconnect_count": 0,
            "last_error": None,
            "session_id": None,
            "history": [],
        }
    return self._telemetry[name]


def safe_diagnostic(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value)
    return text[:80] if re.fullmatch(r"mcp_error:[a-z0-9_.-]+", text[:80]) and len(text) <= 80 else "mcp_error:internal"


def pending_request_count(self: MCPManager, name: str) -> int | None:
    session = self._sse_sessions.get(name)
    pending = session.get("pending") if session else None
    if isinstance(pending, dict):
        return len(pending)
    return None


def coerce_optional_int(self: MCPManager, value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    return None


def capability_contribution_items(self: MCPManager) -> list[str]:
    items: list[str] = []
    for server_name, status in self.status.items():
        raw_tools = status.get("tools")
        if isinstance(raw_tools, list) and raw_tools:
            for tool in raw_tools:
                if isinstance(tool, dict) and isinstance(tool.get("name"), str):
                    items.append(f"{server_name}:{tool['name']}")
            continue
        if server_name in self.servers:
            items.append(server_name)
    if items:
        return sorted(set(items))
    return sorted(self.servers.keys())


def append_history(
    self: MCPManager,
    name: str,
    event: str,
    detail: str = "",
    *,
    status: str = "info",
    transport: str | None = None,
    tool: str | None = None,
    request_id: str | None = None,
    duration_ms: int | None = None,
    error: str | None = None,
    session_id: str | None = None,
    pending_requests: int | None = None,
    args_keys: list[str] | None = None,
    output_chars: int | None = None,
) -> None:
    from . import mcp_manager

    telemetry = self._ensure_telemetry(name)
    history = telemetry.setdefault("history", [])
    server = self.servers.get(name)
    entry = MCPHistoryEntry(
        timestamp=mcp_manager.datetime.now().isoformat(),
        event=event,
        status=status,
        detail=detail,
        transport=transport or (server.transport if server else None),
        tool=tool,
        request_id=request_id,
        duration_ms=duration_ms,
        error=self._safe_diagnostic(error),
        session_id=session_id or telemetry.get("session_id"),
        pending_requests=pending_requests if pending_requests is not None else self._pending_request_count(name),
        total_calls=int(telemetry.get("total_calls") or 0),
        total_failures=int(telemetry.get("total_failures") or 0),
        args_keys=args_keys,
        output_chars=output_chars,
    )
    history.append(entry.to_dict())
    telemetry["history"] = history[-10:]


def history_entries_for_status(self: MCPManager, status: dict[str, Any]) -> list[MCPHistoryEntry]:
    raw_history = status.get("history")
    if not isinstance(raw_history, list):
        return []
    entries: list[MCPHistoryEntry] = []
    for item in raw_history:
        if not isinstance(item, dict):
            continue
        args_keys = item.get("args_keys")
        entries.append(MCPHistoryEntry(
            timestamp=str(item.get("timestamp") or ""),
            event=str(item.get("event") or "unknown"),
            status=str(item.get("status") or "info"),
            detail=str(item.get("detail") or ""),
            transport=item.get("transport") if item.get("transport") is None else str(item.get("transport")),
            tool=item.get("tool") if item.get("tool") is None else str(item.get("tool")),
            request_id=item.get("request_id") if item.get("request_id") is None else str(item.get("request_id")),
            duration_ms=self._coerce_optional_int(item.get("duration_ms")),
            error=item.get("error") if item.get("error") is None else str(item.get("error")),
            session_id=item.get("session_id") if item.get("session_id") is None else str(item.get("session_id")),
            pending_requests=self._coerce_optional_int(item.get("pending_requests")),
            total_calls=self._coerce_optional_int(item.get("total_calls")),
            total_failures=self._coerce_optional_int(item.get("total_failures")),
            args_keys=[str(value) for value in args_keys] if isinstance(args_keys, list) else None,
            output_chars=self._coerce_optional_int(item.get("output_chars")),
        ))
    return entries


def snapshot(self: MCPManager) -> dict[str, Any]:
    self._ensure_store_ready()
    capability_items = self._capability_contribution_items()
    contribution_summary = [
        {
            "category": "ui",
            "count": 0,
            "items": [],
        },
        {
            "category": "capability",
            "count": len(capability_items),
            "items": capability_items,
        },
        {
            "category": "event",
            "count": sum(len((self._telemetry.get(name, {}) or {}).get("history", [])) for name in self.servers),
            "items": [f"history:{name}" for name in self.servers],
        },
        {
            "category": "policy",
            "count": sum(1 for server in self.servers.values() if server.enabled),
            "items": [server.name for server in self.servers.values() if server.enabled],
        },
    ]
    snapshot = MCPSnapshot(
        servers={
            name: MCPServerConfigSnapshot(
                name=server.name,
                base_url=server.public_base_url,
                transport=server.transport,
                enabled=server.enabled,
                command=server.command,
                args=list(server.args or []),
                env_keys=sorted((server.env or {}).keys()),
                header_keys=sorted((server.headers or {}).keys()),
            )
            for name, server in self.servers.items()
        },
        status={
            name: MCPServerStatusSnapshot(
                enabled=bool(status.get("enabled", False)),
                ok=bool(status.get("ok", False)),
                status_code=status.get("status_code"),
                message=status.get("message"),
                transport=status.get("transport"),
                connected=status.get("connected"),
                pending_requests=status.get("pending_requests"),
                total_calls=status.get("total_calls"),
                total_failures=status.get("total_failures"),
                reconnect_count=status.get("reconnect_count"),
                last_error=status.get("last_error"),
                session_id=status.get("session_id"),
                history=self._history_entries_for_status(status),
                tools_count=self._coerce_optional_int(status.get("tools_count")),
                resources_count=self._coerce_optional_int(status.get("resources_count")),
                prompts_count=self._coerce_optional_int(status.get("prompts_count")),
                tools=self._coerce_inventory_items(status.get("tools")),
                resources=self._coerce_inventory_items(status.get("resources")),
                prompts=self._coerce_inventory_items(status.get("prompts")),
                inventory_error=status.get("inventory_error") if status.get("inventory_error") is None else str(status.get("inventory_error")),
            )
            for name, status in self.status.items()
        },
    )
    payload = snapshot.to_dict()
    if self._vault_error:
        payload["storageError"] = self._vault_error
    payload["contributionSummary"] = contribution_summary
    payload["presets"] = self.presets_snapshot()
    return payload
