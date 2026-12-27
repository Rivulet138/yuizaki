"""MCP configuration values, public projections, and environment templates."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit


def redact_mcp_url(value: str) -> str:
    """Project endpoint metadata without URL credentials or query values."""
    if not value:
        return ""
    try:
        parsed = urlsplit(str(value))
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            return "[REDACTED_URL]"
        netloc = parsed.netloc.rsplit("@", 1)[-1]
        query = [(key, "[REDACTED]") for key, _ in parse_qsl(parsed.query, keep_blank_values=True)]
        return urlunsplit((parsed.scheme, netloc, parsed.path, urlencode(query), ""))
    except (TypeError, ValueError):
        return "[REDACTED_URL]"


@dataclass
class MCPServerConfig:
    name: str
    base_url: str
    transport: str = "http"
    enabled: bool = True
    command: str | None = None
    args: list[str] | None = None
    env: dict[str, str] | None = None
    headers: dict[str, str] | None = None

    @property
    def public_base_url(self) -> str:
        return redact_mcp_url(self.base_url)


@dataclass
class MCPServerPreset:
    id: str
    name: str
    description: str
    category: str
    transport: str
    base_url: str = ""
    command: str | None = None
    args: list[str] | None = None
    env: dict[str, str] | None = None
    headers: dict[str, str] | None = None
    enabled: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "category": self.category,
            "transport": self.transport,
            "base_url": redact_mcp_url(self.base_url),
            "command": self.command,
            "args": list(self.args or []),
            "env_keys": sorted((self.env or {}).keys()),
            "header_keys": sorted((self.headers or {}).keys()),
            "enabled": self.enabled,
        }

    def to_server_config(self) -> MCPServerConfig:
        return MCPServerConfig(
            name=self.id,
            base_url=self.base_url,
            transport=self.transport,
            enabled=self.enabled,
            command=self.command,
            args=list(self.args or []),
            env=dict(self.env or {}),
            headers=dict(self.headers or {}),
        )


def npx_command() -> str:
    return "npx.cmd" if os.name == "nt" else "npx"


def npm_global_command(command_name: str) -> str:
    suffix = ".cmd" if os.name == "nt" else ""
    candidate = Path.home() / "AppData" / "Roaming" / "npm" / f"{command_name}{suffix}"
    if os.name == "nt" and candidate.exists():
        return candidate.as_posix()
    return f"{command_name}{suffix}"


def command_from_env(env_key: str, default_command: str) -> str:
    return os.getenv(env_key, "").strip() or default_command


def url_from_env(env_key: str, default_url: str = "") -> str:
    return (os.getenv(env_key, "").strip() or default_url).rstrip("/")


def browser_mcp_url_from_env() -> str:
    return (
        os.getenv("YUIZAKI_BROWSER_MCP_URL", "").strip()
        or os.getenv("YUIZAKI_MCP_PLAYWRIGHT_URL", "").strip()
    ).rstrip("/")


def resolve_template_value(value: str) -> tuple[str, list[str]]:
    missing: list[str] = []

    def replace_env(match: re.Match[str]) -> str:
        key = match.group(1)
        fallback = match.group(2) or ""
        env_value = os.getenv(key, "") or fallback
        if not env_value:
            missing.append(key)
        return env_value

    resolved = re.sub(r"\{env:([A-Za-z_][A-Za-z0-9_]*)(?:\|([^}]*))?\}", replace_env, value)
    return resolved, missing


def resolved_mapping(mapping: dict[str, str] | None) -> dict[str, str]:
    resolved: dict[str, str] = {}
    for raw_key, raw_value in (mapping or {}).items():
        key = str(raw_key).strip()
        value, missing = resolve_template_value(str(raw_value))
        if not key or missing or not value.strip():
            continue
        resolved[key] = value
    return resolved
