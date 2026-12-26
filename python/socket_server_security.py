from __future__ import annotations

import ipaddress
import os
import secrets
from collections.abc import Mapping
from typing import cast
from urllib.parse import urlsplit

from modules.system.backend_api_auth import is_loopback_client

_TRUSTED_PACKAGED_SOCKET_ORIGIN = "yuizaki-app://renderer"

def _parse_port(value: str | None, fallback: int) -> int:
    try:
        port = int(str(value or "").strip())
    except ValueError:
        return fallback
    return port if 0 < port <= 65535 else fallback


def _normalize_socket_origin(value: str) -> str | None:
    origin = value.strip()
    origin = origin.removesuffix("/")
    try:
        parsed = urlsplit(origin)
        port = parsed.port
    except ValueError:
        return None
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path
        or parsed.query
        or parsed.fragment
    ):
        return None

    hostname = parsed.hostname
    try:
        if ":" in hostname:
            normalized_host = f"[{ipaddress.ip_address(hostname)}]"
        elif all(character.isdigit() or character == "." for character in hostname):
            normalized_host = str(ipaddress.ip_address(hostname))
        else:
            ascii_hostname = hostname.encode("idna").decode("ascii")
            labels = ascii_hostname.split(".")
            if (
                ascii_hostname != hostname
                or len(ascii_hostname) > 253
                or any(
                    not label
                    or len(label) > 63
                    or label[0] == "-"
                    or label[-1] == "-"
                    or any(character not in "abcdefghijklmnopqrstuvwxyz0123456789-" for character in label)
                    for label in labels
                )
            ):
                return None
            normalized_host = ascii_hostname
    except (UnicodeError, ValueError):
        return None

    authority = normalized_host if port is None else f"{normalized_host}:{port}"
    return origin if origin == f"{parsed.scheme}://{authority}" else None


def _default_socket_allowed_origins() -> list[str]:
    control_port = _parse_port(os.getenv("CONTROL_SERVER_PORT"), 38945)
    renderer_port = _parse_port(os.getenv("VITE_DEV_SERVER_PORT") or os.getenv("YUIZAKI_RENDERER_DEV_PORT"), 5173)
    candidates = [
        f"http://127.0.0.1:{control_port}",
        f"http://localhost:{control_port}",
        f"http://127.0.0.1:{renderer_port}",
        f"http://localhost:{renderer_port}",
        *[origin.strip() for origin in os.getenv("YUIZAKI_EXTRA_ALLOWED_ORIGINS", "").split(",") if origin.strip()],
    ]
    origins = [_normalize_socket_origin(candidate) for candidate in candidates]
    return list(dict.fromkeys([origin for origin in origins if origin] + [_TRUSTED_PACKAGED_SOCKET_ORIGIN]))


def _parse_socket_allowed_origins(value: str | None) -> list[str]:
    if not value or not value.strip():
        return _default_socket_allowed_origins()
    origins = [_normalize_socket_origin(origin) for origin in value.split(",")]
    return list(dict.fromkeys([origin for origin in origins if origin] + [_TRUSTED_PACKAGED_SOCKET_ORIGIN]))


def _extract_socket_auth_token(auth: object) -> str:
    if not isinstance(auth, Mapping):
        return ""
    auth_map = cast(Mapping[object, object], auth)
    raw_token = auth_map.get("token") or auth_map.get("backend_token")
    if isinstance(raw_token, str):
        return raw_token.strip()
    raw_authorization = auth_map.get("authorization")
    if isinstance(raw_authorization, str):
        authorization = raw_authorization.strip()
        if authorization.startswith("Bearer "):
            return authorization[7:].strip()
    return ""


def _socket_client_host(environ: object | None) -> str | None:
    if not isinstance(environ, Mapping):
        return None
    raw_remote_addr = environ.get("REMOTE_ADDR") or environ.get("REMOTE_HOST")
    if isinstance(raw_remote_addr, str) and raw_remote_addr.strip():
        return raw_remote_addr.strip()
    raw_scope = environ.get("asgi.scope")
    if isinstance(raw_scope, Mapping):
        raw_client = raw_scope.get("client")
        if isinstance(raw_client, (tuple, list)) and raw_client:
            return str(raw_client[0])
    return None


def _socket_auth_allowed(auth: object, backend_api_token: str, environ: object | None = None) -> bool:
    if is_loopback_client(_socket_client_host(environ)):
        return True
    if not backend_api_token:
        return False
    token = _extract_socket_auth_token(auth)
    return bool(token) and secrets.compare_digest(token, backend_api_token)
