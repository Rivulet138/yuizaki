"""Small injectable HTTP transport and endpoint validation for connectors."""
from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


def validate_bridge_url(value: Any) -> str:
    """Validate a bridge origin before it can receive connector credentials."""
    normalized = str(value or "").strip()[:512]
    if not normalized:
        return ""
    try:
        parsed = urlsplit(normalized)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise ValueError("bridge URL must use http:// or https:// with a hostname")
        if parsed.username or parsed.password:
            raise ValueError("bridge URL must not contain URL credentials")
        if parsed.fragment:
            raise ValueError("bridge URL must not contain a fragment")
        if any(ord(char) < 0x20 for char in normalized):
            raise ValueError("bridge URL contains control characters")
        if parsed.port is not None and not 1 <= parsed.port <= 65535:
            raise ValueError("bridge URL port is invalid")
    except ValueError:
        raise
    except (TypeError, UnicodeError) as exc:
        raise ValueError("bridge URL is invalid") from exc
    return normalized.rstrip("/")


def _read_json_response(response: Any, *, include_sent: bool) -> Mapping[str, Any]:
    raw = response.read(512 * 1024)
    status_code = int(getattr(response, "status", response.getcode()))
    parsed: Mapping[str, Any] = {}
    if raw:
        decoded = json.loads(raw.decode("utf-8"))
        if isinstance(decoded, Mapping):
            parsed = decoded
    result = dict(parsed)
    result.setdefault("ok", 200 <= status_code < 300)
    if include_sent:
        result.setdefault("sent", 200 <= status_code < 300)
    result["status_code"] = status_code
    return result


def default_http_json(
    method: str,
    url: str,
    headers: Mapping[str, str],
    payload: Mapping[str, Any],
) -> Mapping[str, Any]:
    body = json.dumps(dict(payload), ensure_ascii=False).encode("utf-8")
    request = Request(url, data=body, headers={"Content-Type": "application/json", **dict(headers)}, method=method)
    with urlopen(request, timeout=15) as response:
        return _read_json_response(response, include_sent=True)


def default_http_post(url: str, headers: Mapping[str, str], payload: Mapping[str, Any]) -> Mapping[str, Any]:
    return default_http_json("POST", url, headers, payload)


def default_http_patch(url: str, headers: Mapping[str, str], payload: Mapping[str, Any]) -> Mapping[str, Any]:
    return default_http_json("PATCH", url, headers, payload)


def default_http_get(url: str, headers: Mapping[str, str]) -> Mapping[str, Any]:
    request = Request(url, headers=dict(headers), method="GET")
    with urlopen(request, timeout=15) as response:
        return _read_json_response(response, include_sent=False)
