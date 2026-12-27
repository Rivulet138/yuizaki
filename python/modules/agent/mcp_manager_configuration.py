"""Server configuration, preset installation and persisted mutations."""

from __future__ import annotations

import asyncio
import os
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qsl, urlsplit

from ..tools.mcp_bridge import MCPToolError
from .mcp_config import MCPServerConfig

if TYPE_CHECKING:
    from .mcp_manager import MCPManager
else:
    MCPManager = Any


def server_requires_vault(self: MCPManager, server: MCPServerConfig) -> bool:
    from . import mcp_manager

    try:
        parsed = urlsplit(server.base_url)
        if parsed.username or parsed.password:
            return True
        if any(mcp_manager.MCP_SECRET_QUERY_KEYS.search(key) for key, _ in parse_qsl(parsed.query, keep_blank_values=True)):
            return True
    except ValueError:
        return True
    for mapping in (server.env or {}, server.headers or {}):
        if any("{env:" not in str(value) for value in mapping.values()):
            return True
    return False


def custom_stdio_enabled(self: MCPManager) -> bool:
    return os.getenv("YUIZAKI_ALLOW_CUSTOM_MCP_STDIO", "").strip().lower() in {"1", "true", "yes", "on"}


def matches_stdio_preset(self: MCPManager, server: MCPServerConfig) -> bool:
    for preset in self._preset_definitions():
        preset_server = preset.to_server_config()
        if (
            preset_server.transport == "stdio"
            and preset_server.name == server.name
            and preset_server.command == server.command
            and list(preset_server.args or []) == list(server.args or [])
            and dict(preset_server.env or {}) == dict(server.env or {})
        ):
            return True
    return False


def stdio_launch_allowed(self: MCPManager, server: MCPServerConfig) -> bool:
    return self._custom_stdio_enabled() or self._matches_stdio_preset(server)


def presets_snapshot(self: MCPManager) -> list[dict[str, Any]]:
    installed = set(self.servers.keys())
    payload: list[dict[str, Any]] = []
    for preset in self._preset_definitions():
        item = preset.to_dict()
        item["installed"] = preset.id in installed
        payload.append(item)
    return payload


def default_server_configs(self: MCPManager) -> dict[str, MCPServerConfig]:
    browser_mcp_url = self._browser_mcp_url_from_env()
    return {
        "playwright": MCPServerConfig(
            name="playwright",
            base_url=browser_mcp_url,
            transport="http",
            enabled=bool(browser_mcp_url),
            command="node",
            args=["server.mjs", "--stdio"],
        )
    }


def builtin_server_configs(self: MCPManager) -> dict[str, MCPServerConfig]:
    servers = self._default_server_configs()
    for preset in self._preset_definitions():
        servers.setdefault(preset.id, preset.to_server_config())
    return servers


def coerce_server_config(self: MCPManager, name: str, payload: Any) -> MCPServerConfig | None:
    if not isinstance(payload, dict):
        return None
    allowed_fields = MCPServerConfig.__dataclass_fields__.keys()
    cleaned = {field: payload[field] for field in allowed_fields if field in payload}
    if not isinstance(cleaned.get("name", name), str) or not isinstance(cleaned.get("base_url", ""), str) or not isinstance(cleaned.get("transport", ""), str):
        return None
    if "enabled" in cleaned and not isinstance(cleaned["enabled"], bool):
        return None
    if "command" in cleaned and cleaned["command"] is not None and not isinstance(cleaned["command"], str):
        return None
    if "args" in cleaned and cleaned["args"] is not None and (not isinstance(cleaned["args"], list) or not all(isinstance(item, str) for item in cleaned["args"])):
        return None
    for key in ("env", "headers"):
        if key in cleaned and cleaned[key] is not None and (not isinstance(cleaned[key], dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in cleaned[key].items())):
            return None
    cleaned["name"] = cleaned.get("name") or name
    try:
        return MCPServerConfig(**cleaned)
    except TypeError:
        return None


def merge_builtin_server_configs(self: MCPManager) -> bool:
    changed = False
    for name, server in self._builtin_server_configs().items():
        if name not in self.servers:
            self.servers[name] = server
            changed = True
    return changed


def migrate_legacy_browser_mcp_default(self: MCPManager) -> bool:
    from . import mcp_manager

    server = self.servers.get("playwright")
    if server is None:
        return False
    if server.base_url.rstrip("/") not in mcp_manager.LEGACY_BROWSER_MCP_DEFAULT_URLS | {""}:
        return False
    if server.transport != "http" or server.command != "node" or (server.args or []) != ["server.mjs", "--stdio"]:
        return False
    browser_mcp_url = self._browser_mcp_url_from_env()
    if server.base_url == browser_mcp_url:
        return False
    server.base_url = browser_mcp_url
    return True


def set_enabled(self: MCPManager, name: str, enabled: bool) -> dict[str, Any] | None:
    from . import mcp_manager

    self._ensure_store_ready()
    server = self.servers.get(name)
    if server is None:
        return None
    previous_enabled = server.enabled
    server.enabled = enabled
    try:
        self._save_store()
    except Exception:
        server.enabled = previous_enabled
        raise
    if not enabled:
        self._unregister_dynamic_tools(name)
        session = self._stdio_sessions.pop(name, None)
        if session is not None:
            asyncio.create_task(self._close_stdio_session(session), name=f"mcp-stdio-close-{name}").add_done_callback(mcp_manager._log_task_exception)
        sse_session = self._sse_sessions.pop(name, None)
        if sse_session is not None:
            asyncio.create_task(self._close_sse_session(sse_session), name=f"mcp-sse-close-{name}").add_done_callback(mcp_manager._log_task_exception)
        self._streamable_http_sessions.pop(name, None)
        telemetry = self._ensure_telemetry(name)
        telemetry["session_id"] = None
        self._append_history(name, "disabled", "server disabled", status="disabled")
    else:
        self._append_history(name, "enabled", "server enabled", status="enabled")
    if previous_enabled != enabled:
        mcp_manager.activity_logger.info("MCP 服务 %s 已%s", name, "启用" if enabled else "停用")
    return self._server_public_payload(server)


def add_server(
    self: MCPManager,
    name: str,
    base_url: str,
    transport: str = "http",
    enabled: bool = True,
    command: str | None = None,
    args: list[str] | None = None,
    env: dict[str, str] | None = None,
    headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    from . import mcp_manager

    self._ensure_store_ready()
    server = MCPServerConfig(name=name, base_url=base_url, transport=transport, enabled=enabled, command=command, args=args, env=env, headers=headers)
    if server.transport == "stdio" and not self._stdio_launch_allowed(server):
        raise MCPToolError("Custom stdio MCP registration is disabled; install a preset or set YUIZAKI_ALLOW_CUSTOM_MCP_STDIO=true")
    if self._server_requires_vault(server) and not self._vault_configured():
        raise MCPToolError("mcp_error:credential_storage_unavailable")
    if self._store_pending:
        self.servers = self._builtin_server_configs()
        self._store_pending = False
        self._store_metadata["builtin_preset_version"] = mcp_manager.MCP_BUILTIN_PRESET_STORE_VERSION
    previous_server = self.servers.get(name)
    self.servers[name] = server
    try:
        self._save_store()
    except Exception:
        if previous_server is None:
            self.servers.pop(name, None)
        else:
            self.servers[name] = previous_server
        raise
    self._append_history(name, "added", "server registered", status="ok", transport=transport)
    return self._server_public_payload(server)


def install_preset(self: MCPManager, preset_id: str) -> dict[str, Any] | None:
    from . import mcp_manager

    self._ensure_store_ready()
    preset = next((item for item in self._preset_definitions() if item.id == preset_id), None)
    if preset is None:
        return None
    server = preset.to_server_config()
    if self._store_pending:
        self.servers = self._builtin_server_configs()
        self._store_pending = False
        self._store_metadata["builtin_preset_version"] = mcp_manager.MCP_BUILTIN_PRESET_STORE_VERSION
    previous_server = self.servers.get(server.name)
    self.servers[server.name] = server
    try:
        self._save_store()
    except Exception:
        if previous_server is None:
            self.servers.pop(server.name, None)
        else:
            self.servers[server.name] = previous_server
        raise
    self._append_history(server.name, "preset_installed", preset.name, status="ok", transport=server.transport)
    return self._server_public_payload(server)


def remove_server(self: MCPManager, name: str) -> bool:
    from . import mcp_manager

    self._ensure_store_ready()
    if name not in self.servers:
        return False
    if self._store_pending:
        self.servers = self._builtin_server_configs()
        self._store_pending = False
        self._store_metadata["builtin_preset_version"] = mcp_manager.MCP_BUILTIN_PRESET_STORE_VERSION
    removed_server = self.servers[name]
    removed_status = self.status.get(name)
    self.servers.pop(name, None)
    self.status.pop(name, None)
    try:
        self._save_store()
    except Exception:
        self.servers[name] = removed_server
        if removed_status is not None:
            self.status[name] = removed_status
        raise
    session = self._stdio_sessions.pop(name, None)
    if session is not None:
        asyncio.create_task(self._close_stdio_session(session), name=f"mcp-stdio-remove-{name}").add_done_callback(mcp_manager._log_task_exception)
    sse_session = self._sse_sessions.pop(name, None)
    if sse_session is not None:
        asyncio.create_task(self._close_sse_session(sse_session), name=f"mcp-sse-remove-{name}").add_done_callback(mcp_manager._log_task_exception)
    self._unregister_dynamic_tools(name)
    self._append_history(name, "removed", "server removed", status="removed")
    return True
