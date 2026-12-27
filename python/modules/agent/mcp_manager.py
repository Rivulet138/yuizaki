from __future__ import annotations

import asyncio
import hashlib
import json as json  # noqa: PLC0414
import logging
import os
import re
import threading
import uuid as uuid  # noqa: PLC0414
from datetime import datetime as datetime  # noqa: PLC0414
from pathlib import Path
from time import monotonic as monotonic  # noqa: PLC0414
from time import perf_counter as perf_counter  # noqa: PLC0414
from typing import Any

import httpx as httpx  # noqa: PLC0414

from ..core.file_lock import exclusive_file_lock as exclusive_file_lock  # noqa: PLC0414
from ..core.paths import data_dir_from_env
from ..tools.mcp_bridge import MCPToolError as MCPToolError  # noqa: PLC0414
from ..tools.mcp_bridge import call_http_mcp_tool as call_http_mcp_tool  # noqa: PLC0414
from . import (
    mcp_config,
    mcp_manager_configuration,
    mcp_manager_lifecycle,
    mcp_manager_projection,
    mcp_manager_tools,
)
from .mcp_config import MCPServerConfig as MCPServerConfig  # noqa: PLC0414
from .mcp_config import MCPServerPreset as MCPServerPreset  # noqa: PLC0414
from .mcp_inventory import (
    coerce_inventory_items,
    empty_inventory,
    inventory_from_manifest,
)
from .mcp_presets import preset_definitions
from .mcp_sse import (
    SSE_READY_TIMEOUT_SECONDS as SSE_READY_TIMEOUT_SECONDS,  # noqa: PLC0414
)
from .mcp_sse import SSEMixin
from .mcp_stdio import StdioMixin
from .mcp_store import MCPStoreMixin
from .mcp_store import _coerce_pointer_generation as _coerce_pointer_generation  # noqa: PLC0414
from .mcp_streamable_http import StreamableHTTPMixin
from .models import MCPInventoryItem
from .tool_registry import ToolRegistry

logger = logging.getLogger(__name__)
activity_logger = logging.getLogger("yuizaki.activity")


SSE_TOOL_TIMEOUT_SECONDS = 60.0
MCP_STATUS_REFRESH_TIMEOUT_SECONDS = 3.0
MCP_PROTOCOL_VERSION = "2025-06-18"
MCP_BUILTIN_PRESET_STORE_VERSION = 1
LEGACY_BROWSER_MCP_DEFAULT_URLS = {"http://127.0.0.1:7777", "http://localhost:7777"}
MCP_STDIO_INHERITED_ENV_KEYS = frozenset({
    "APPDATA", "COMSPEC", "HOME", "LANG", "LC_ALL", "LOCALAPPDATA",
    "NODE_PATH", "PATH", "PATHEXT", "SYSTEMDRIVE", "SYSTEMROOT",
    "TEMP", "TMP", "USERPROFILE", "WINDIR",
})
MCP_VAULT_REF_VERSION = 1
MCP_STORE_RETRY_SECONDS = 2.0
MCP_SECRET_QUERY_KEYS = re.compile(r"(?:token|secret|password|passwd|api[_-]?key|auth|credential|signature|sig)", re.IGNORECASE)


def _safe_exception_code(exc: BaseException) -> str:
    name = re.sub(r"[^A-Za-z0-9_.-]", "_", type(exc).__name__ or "Exception")[:64]
    return f"mcp_error:{name.lower()}"


def _log_task_exception(task: asyncio.Task[object]) -> None:
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:
        logger.warning("Background MCP task failed (%s)", _safe_exception_code(exc))


class MCPManager(MCPStoreMixin, StreamableHTTPMixin, StdioMixin, SSEMixin):
    def __init__(self, store_file: str | Path | None = None) -> None:
        self._store_file = Path(store_file) if store_file is not None else data_dir_from_env() / "mcp_servers.json"
        self._vault_url = os.getenv("YUIZAKI_MCP_VAULT_URL", "").strip().rstrip("/")
        self._vault_token = os.getenv("YUIZAKI_MCP_VAULT_TOKEN", "").strip()
        configured_namespace = os.getenv("YUIZAKI_MCP_VAULT_NAMESPACE", "").strip()
        self._vault_namespace = configured_namespace or hashlib.sha256(str(self._store_file.resolve()).encode("utf-8")).hexdigest()[:32]
        self._vault_reference: str | None = None
        self._vault_error: str | None = None
        self._store_pending = False
        self._store_retry_at = 0.0
        self._store_retry_lock = threading.Lock()
        # Serialize load/mutate/save in-process and across processes: the
        # pointer file and the vault document it references must move
        # together, or two backends silently overwrite each other's servers.
        self._store_lock = threading.RLock()
        self._store_transaction_depth = 0
        self._pointer_lock_path = self._store_file.with_name(f"{self._store_file.name}.lock")
        self._pointer_generation = 0
        self.servers: dict[str, MCPServerConfig] = {}
        self.status: dict[str, dict[str, Any]] = {}
        self._stdio_sessions: dict[str, dict[str, Any]] = {}
        self._sse_sessions: dict[str, dict[str, Any]] = {}
        self._streamable_http_sessions: dict[str, dict[str, Any]] = {}
        self._telemetry: dict[str, dict[str, Any]] = {}
        self._registry: ToolRegistry | None = None
        self._registered_dynamic_tools_by_server: dict[str, set[str]] = {}
        self._store_metadata: dict[str, Any] = {}
        self._load_store()

    def _python_root(self) -> Path:
        return Path(__file__).resolve().parents[2]

    def _project_root(self) -> Path:
        return Path(__file__).resolve().parents[3]

    _npx_command = staticmethod(mcp_config.npx_command)
    _npm_global_command = staticmethod(mcp_config.npm_global_command)
    _command_from_env = staticmethod(mcp_config.command_from_env)
    _url_from_env = staticmethod(mcp_config.url_from_env)
    _browser_mcp_url_from_env = staticmethod(mcp_config.browser_mcp_url_from_env)
    _resolve_template_value = staticmethod(mcp_config.resolve_template_value)
    _resolved_mapping = staticmethod(mcp_config.resolved_mapping)

    @property
    def _streamable_http_protocol_version(self) -> str:
        # Resolve the manager constant at call time to preserve its patch point.
        return MCP_PROTOCOL_VERSION

    @property
    def _stdio_protocol_version(self) -> str:
        return MCP_PROTOCOL_VERSION

    @property
    def _mcp_tool_timeout_seconds(self) -> float:
        return SSE_TOOL_TIMEOUT_SECONDS

    @property
    def _transport_logger(self) -> logging.Logger:
        return logger

    def _log_transport_task_exception(self, task: asyncio.Task[object]) -> None:
        _log_task_exception(task)

    def _stdio_process_env(self, server: MCPServerConfig) -> dict[str, str]:
        inherited = {
            key: value
            for key, value in os.environ.items()
            if key.upper() in MCP_STDIO_INHERITED_ENV_KEYS
        }
        inherited.update(self._resolved_mapping(server.env))
        return inherited

    def _request_headers(self, server: MCPServerConfig, base_headers: dict[str, str] | None = None) -> dict[str, str]:
        headers = dict(base_headers or {})
        headers.update(self._resolved_mapping(server.headers))
        return headers

    def _preset_definitions(self) -> list[MCPServerPreset]:
        return preset_definitions()

    @staticmethod
    def _safe_exception_code(exc: BaseException) -> str:
        """Return a bounded diagnostic code without exposing exception text."""
        return _safe_exception_code(exc)

    def _empty_inventory(self, inventory_error: str | None = None) -> dict[str, Any]:
        return empty_inventory(inventory_error)

    def _coerce_inventory_items(self, value: Any) -> list[MCPInventoryItem]:
        return coerce_inventory_items(value)

    def _inventory_from_manifest(self, payload: Any, inventory_error: str | None = None) -> dict[str, Any]:
        return inventory_from_manifest(payload, inventory_error)

    # Bind the extracted implementations as methods on the existing manager.
    _server_requires_vault = mcp_manager_configuration.server_requires_vault
    _custom_stdio_enabled = mcp_manager_configuration.custom_stdio_enabled
    _matches_stdio_preset = mcp_manager_configuration.matches_stdio_preset
    _stdio_launch_allowed = mcp_manager_configuration.stdio_launch_allowed
    presets_snapshot = mcp_manager_configuration.presets_snapshot
    _default_server_configs = mcp_manager_configuration.default_server_configs
    _builtin_server_configs = mcp_manager_configuration.builtin_server_configs
    _coerce_server_config = mcp_manager_configuration.coerce_server_config
    _merge_builtin_server_configs = mcp_manager_configuration.merge_builtin_server_configs
    _migrate_legacy_browser_mcp_default = mcp_manager_configuration.migrate_legacy_browser_mcp_default
    set_enabled = mcp_manager_configuration.set_enabled
    add_server = mcp_manager_configuration.add_server
    install_preset = mcp_manager_configuration.install_preset
    remove_server = mcp_manager_configuration.remove_server

    _disabled_status = mcp_manager_lifecycle.disabled_status
    _unsupported_status = mcp_manager_lifecycle.unsupported_status
    _timeout_status = mcp_manager_lifecycle.timeout_status
    _fetch_http_inventory = mcp_manager_lifecycle.fetch_http_inventory
    _check_server_status = mcp_manager_lifecycle.check_server_status
    _refresh_server_status = mcp_manager_lifecycle.refresh_server_status
    refresh_status = mcp_manager_lifecycle.refresh_status
    refresh_one = mcp_manager_lifecycle.refresh_one
    shutdown = mcp_manager_lifecycle.shutdown

    call_tool = mcp_manager_tools.call_tool
    _safe_tool_segment = mcp_manager_tools.safe_tool_segment
    _registered_mcp_tool_name = mcp_manager_tools.registered_mcp_tool_name
    _unregister_dynamic_tools = mcp_manager_tools.unregister_dynamic_tools
    _is_server_tool_available = mcp_manager_tools.is_server_tool_available
    _sync_server_tools = mcp_manager_tools.sync_server_tools
    register_tools = mcp_manager_tools.register_tools

    _server_public_payload = mcp_manager_projection.server_public_payload
    _ensure_telemetry = mcp_manager_projection.ensure_telemetry
    _safe_diagnostic = staticmethod(mcp_manager_projection.safe_diagnostic)
    _pending_request_count = mcp_manager_projection.pending_request_count
    _coerce_optional_int = mcp_manager_projection.coerce_optional_int
    _capability_contribution_items = mcp_manager_projection.capability_contribution_items
    _append_history = mcp_manager_projection.append_history
    _history_entries_for_status = mcp_manager_projection.history_entries_for_status
    snapshot = mcp_manager_projection.snapshot
