"""Local desktop automation tools.

Initial minimal set for MCP-style tool calling:

- open_app(name)
- open_url(url)
- read_file(path)
- write_file(path, content)

These are intentionally conservative and avoid arbitrary shell execution.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import webbrowser
from html import unescape
from ipaddress import ip_address
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus, unquote, urlsplit, urlunsplit
from urllib.request import Request, urlopen

PROJECT_ROOT = Path(__file__).resolve().parents[3]
LOCAL_TOOL_ROOTS_ENV = "YUIZAKI_LOCAL_TOOL_ROOTS"
SENSITIVE_FILE_SUFFIXES = {".db", ".key", ".p12", ".pem", ".pfx", ".sqlite", ".sqlite3"}
SENSITIVE_FILE_NAMES = {"credentials.json", "permissions.json", "secrets.json", "settings.json"}
SENSITIVE_DIRECTORY_NAMES = {".aws", ".azure", ".git", ".gnupg", ".ssh", "userdata"}


class LocalToolError(Exception):
    """Custom error type for local tool failures."""


def _is_valid_url_host(host: str) -> bool:
    candidate = host.rstrip(".")
    if not candidate:
        return False
    try:
        ip_address(candidate)
        return True
    except ValueError:
        pass
    try:
        ascii_host = candidate.encode("idna").decode("ascii")
    except UnicodeError:
        return False
    if len(ascii_host) > 253:
        return False
    labels = ascii_host.split(".")
    return all(
        label
        and len(label) <= 63
        and re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?", label) is not None
        for label in labels
    )


def _is_path_inside(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def _allowed_file_roots() -> list[Path]:
    raw_roots = os.getenv(LOCAL_TOOL_ROOTS_ENV, "")
    roots: list[Path] = [] if raw_roots.strip() else [PROJECT_ROOT]
    for raw_root in raw_roots.split(os.pathsep):
        value = raw_root.strip()
        if not value:
            continue
        roots.append(Path(value).expanduser())

    resolved_roots: list[Path] = []
    seen: set[str] = set()
    for root in roots:
        try:
            resolved = root.resolve()
        except OSError:
            continue
        key = os.path.normcase(str(resolved))
        if key not in seen:
            seen.add(key)
            resolved_roots.append(resolved)
    return resolved_roots


def _resolve_local_file_path(path: str) -> Path:
    raw_path = (path or "").strip()
    if not raw_path:
        raise LocalToolError("File path is required")

    candidate = Path(raw_path).expanduser()
    if not candidate.is_absolute():
        candidate = Path.cwd() / candidate
    try:
        resolved = candidate.resolve()
    except OSError as exc:
        raise LocalToolError(str(exc)) from exc

    roots = _allowed_file_roots()
    if not any(_is_path_inside(resolved, root) for root in roots):
        root_text = ", ".join(str(root) for root in roots)
        raise LocalToolError(
            f"File path is outside allowed local tool roots. Configure {LOCAL_TOOL_ROOTS_ENV} to set roots. "
            f"Allowed roots: {root_text}"
        )
    return resolved


def _is_sensitive_local_file(path: Path) -> bool:
    name = path.name.lower()
    if name == ".env" or name.endswith(".env") or ".env." in name:
        return True
    if name in SENSITIVE_FILE_NAMES or path.suffix.lower() in SENSITIVE_FILE_SUFFIXES:
        return True
    return any(part.lower() in SENSITIVE_DIRECTORY_NAMES for part in path.parts)


def _normalize_app_name(name: str) -> str:
    clean_name = str(name or "").strip()
    if (
        not clean_name
        or len(clean_name) > 128
        or any(ord(char) < 32 or ord(char) == 127 for char in clean_name)
        or re.fullmatch(r"[\w .()+-]+", clean_name) is None
    ):
        raise LocalToolError("A plain application name is required")
    return clean_name


def open_app(name: str) -> str:
    """Open a desktop application by name.

    NOTE: Implementation is OS-specific and intentionally minimal.
    """

    clean_name = _normalize_app_name(name)
    if os.name == "nt":  # Windows
        try:
            startfile = getattr(os, "startfile", None)
            if startfile is None:
                raise OSError("Windows ShellExecute is unavailable")
            startfile(clean_name)
            return f"Launched application: {clean_name}"
        except OSError as exc:
            raise LocalToolError(str(exc))
    else:
        # On non-Windows platforms, fall back to 'open' / 'xdg-open'
        try:
            if sys.platform == "darwin":  # type: ignore[name-defined]
                subprocess.Popen(["open", "-a", clean_name])
            else:
                subprocess.Popen(["xdg-open", clean_name])
            return f"Launched application: {clean_name}"
        except OSError as exc:  # pragma: no cover - platform dependent
            raise LocalToolError(str(exc))


def open_url(url: str) -> str:
    """Open a URL in the default browser."""

    raw_url = str(url or "")
    if (
        any(ord(char) < 32 or ord(char) == 127 for char in raw_url)
        or "\\" in raw_url
        or re.search(r"(?i)%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)", raw_url) is not None
    ):
        raise LocalToolError("A valid HTTP or HTTPS URL is required")
    clean_url = raw_url.strip()
    try:
        parsed = urlsplit(clean_url)
        host = parsed.hostname
        port = parsed.port
    except (TypeError, ValueError) as exc:
        raise LocalToolError("A valid HTTP or HTTPS URL is required") from exc
    if (
        parsed.scheme.lower() not in {"http", "https"}
        or not host
        or not _is_valid_url_host(host)
        or parsed.username is not None
        or parsed.password is not None
        or port is not None and not (1 <= port <= 65535)
    ):
        raise LocalToolError("A valid HTTP or HTTPS URL is required")

    normalized_host = host.rstrip(".").encode("idna").decode("ascii").lower()
    normalized_netloc = f"[{normalized_host}]" if ":" in normalized_host else normalized_host
    if port is not None:
        normalized_netloc = f"{normalized_netloc}:{port}"
    normalized_url = urlunsplit((parsed.scheme.lower(), normalized_netloc, parsed.path, parsed.query, parsed.fragment))

    try:
        webbrowser.open(normalized_url)
        return f"Opened URL: {normalized_url}"
    except Exception as exc:  # pragma: no cover - system dependent  # noqa: BLE001
        raise LocalToolError(str(exc))


def _strip_html(value: str) -> str:
    text = re.sub(r"<[^>]+>", " ", value)
    text = unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def _extract_duckduckgo_results(html: str, limit: int) -> list[dict[str, str]]:
    results: list[dict[str, str]] = []
    pattern = re.compile(
        r'<a[^>]+class="result__a"[^>]+href="(?P<href>[^"]+)"[^>]*>(?P<title>.*?)</a>.*?'
        r'<a[^>]+class="result__snippet"[^>]*>(?P<snippet>.*?)</a>',
        re.IGNORECASE | re.DOTALL,
    )
    for match in pattern.finditer(html):
        href = unescape(match.group("href"))
        redirect_match = re.search(r"[?&]uddg=([^&]+)", href)
        url = unquote(redirect_match.group(1)) if redirect_match else href
        title = _strip_html(match.group("title"))
        snippet = _strip_html(match.group("snippet"))
        if title and url:
            results.append({"title": title, "url": url, "snippet": snippet})
        if len(results) >= limit:
            break
    return results


def web_search(query: str, limit: int = 5) -> str:
    """Search public web results without requiring an API key."""

    clean_query = query.strip()
    if not clean_query:
        raise LocalToolError("Search query is required")

    safe_limit = max(1, min(int(limit or 5), 8))
    url = f"https://duckduckgo.com/html/?q={quote_plus(clean_query)}"
    request = Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 YuizakiLocalAgent/1.0",
            "Accept": "text/html,application/xhtml+xml",
        },
    )
    try:
        with urlopen(request, timeout=8) as response:
            html = response.read().decode("utf-8", errors="replace")
    except Exception as exc:
        raise LocalToolError(f"Web search failed: {exc}") from exc

    results = _extract_duckduckgo_results(html, safe_limit)
    return json.dumps(
        {
            "query": clean_query,
            "results": results,
            "source": "duckduckgo_html",
        },
        ensure_ascii=False,
    )


def read_file(path: str) -> str:
    """Read a text file from disk.

    The path is resolved relative to the current working directory.
    """

    p = _resolve_local_file_path(path)
    if _is_sensitive_local_file(p):
        raise LocalToolError("Reading this sensitive local file is not allowed")
    if not p.exists() or not p.is_file():
        raise LocalToolError(f"File not found: {p}")
    try:
        return p.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        raise LocalToolError(str(exc))


def write_file(path: str, content: str) -> str:
    """Write text content to a file.

    Creates parent directories if needed.
    """

    p = _resolve_local_file_path(path)
    if _is_sensitive_local_file(p):
        raise LocalToolError("Writing this sensitive local file is not allowed")
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        parent = p.parent.resolve()
        if not any(_is_path_inside(parent, root) for root in _allowed_file_roots()):
            raise LocalToolError("File parent is outside allowed local tool roots")
        fd, temporary_name = tempfile.mkstemp(
            prefix=f".{p.name}.{secrets.token_hex(8)}.",
            dir=str(parent),
            text=True,
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as temporary:
                temporary.write(content)
                temporary.flush()
                os.fsync(temporary.fileno())
            os.replace(temporary_name, p)
        except BaseException:
            try:
                os.unlink(temporary_name)
            except OSError:
                pass
            raise
        return f"Wrote {len(content)} characters to {p}"
    except LocalToolError:
        raise
    except OSError as exc:
        raise LocalToolError(str(exc)) from exc


def dispatch_tool(name: str, args: dict[str, Any]) -> str:
    """Dispatch a tool call by name.

    Returns a string output or raises LocalToolError.
    """

    if name == "open_app":
        return open_app(str(args.get("name", "")))
    if name == "open_url":
        return open_url(str(args.get("url", "")))
    if name == "read_file":
        return read_file(str(args.get("path", "")))
    if name == "write_file":
        return write_file(str(args.get("path", "")), str(args.get("content", "")))
    if name == "web_search":
        try:
            limit = int(args.get("limit", 5) or 5)
        except (TypeError, ValueError) as exc:
            raise LocalToolError("Search result limit must be an integer") from exc
        return web_search(str(args.get("query", "")), limit)

    raise LocalToolError(f"Unknown tool: {name}")
