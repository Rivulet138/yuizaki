"""Settings API endpoints - REST API for configuration management."""

from __future__ import annotations

import asyncio
import json
import os
import socket
from collections.abc import Awaitable, Callable
from ipaddress import ip_address
from typing import Annotated, Protocol, cast
from urllib.parse import urljoin, urlsplit

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Request

from ..llm.client import fetch_available_models, redact_error_text
from ..llm.providers import (
    LlmCredentialError,
    normalize_llm_base_url,
    normalize_llm_provider,
)
from ..tts.capabilities import resolve_tts_provider_capabilities
from .backend_api_auth import verify_backend_api_authorization
from .service_discovery import (
    discover_genie_tts_characters,
    discover_local_runtime_candidates,
)
from .settings_api_reads import (
    DynamicConfigProtocol as DynamicConfigProtocol,  # noqa: PLC0414 - preserve the public import path
)
from .settings_api_reads import (
    SettingsStoreProtocol as SettingsStoreProtocol,  # noqa: PLC0414 - preserve the public import path
)
from .settings_api_runtime import (
    ReloadRuntimeServices as ReloadRuntimeServices,  # noqa: PLC0414 - preserve the public import path
)
from .settings_api_runtime import (
    RuntimeApplyResult as RuntimeApplyResult,  # noqa: PLC0414 - preserve the public import path
)
from .settings_api_transactions import SettingsAPITransactions
from .settings_api_transactions import (
    SettingsCommitResult as SettingsCommitResult,  # noqa: PLC0414 - preserve the public import path
)
from .settings_api_transactions import (
    SettingsSaveResponse as SettingsSaveResponse,  # noqa: PLC0414 - preserve the public import path
)
from .settings_history_store import SettingsHistoryStore
from .settings_models import (
    RuntimeReloadRetryRequest,
    RuntimeReloadSection,
    RuntimeReloadStatusResponse,
    SettingsHistoryResponse,
    SettingsMetadataResponse,
    SettingsMutationResponse,
    SettingsRollbackResponse,
    SettingValueResponse,
)
from .settings_schema import PersistedSettingsSchema
from .settings_store import SETTINGS_SECRET_MASK


def _safe_probe_url(value: str, *, allow_loopback: bool = False) -> str:
    parsed = urlsplit(value if "://" in value else f"http://{value}")
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("SVC Base URL must be an HTTP(S) URL")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError("SVC Base URL has an invalid port") from exc
    if port is not None and not 1 <= port <= 65535:
        raise ValueError("SVC Base URL has an invalid port")
    host = parsed.hostname.rstrip(".")
    try:
        addresses = {ip_address(host)}
    except ValueError:
        try:
            addresses = {ip_address(item[4][0]) for item in socket.getaddrinfo(host, port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)}
        except OSError as exc:
            raise ValueError("SVC Base URL host could not be resolved") from exc
    # Local development services are legitimate, but every resolved address
    # must be loopback when the hostname itself is local.
    local_hostname = host in {"localhost", "localhost.localdomain"}
    if local_hostname:
        if not addresses or not all(address.is_loopback for address in addresses):
            raise ValueError("SVC Base URL localhost resolution is unsafe")
    elif allow_loopback and addresses and all(address.is_loopback for address in addresses):
        pass
    elif any(not address.is_global for address in addresses):
        raise ValueError("SVC Base URL must not target a private or local address")
    normalized = parsed._replace(fragment="").geturl()
    return normalized


router = APIRouter(prefix="/api/settings", tags=["settings"])
_settings_api: SettingsAPI | None = None


class TestableClientProtocol(Protocol):
    async def test_connection(self) -> dict[str, object]: ...


ClientProvider = Callable[[], TestableClientProtocol | None]


def get_settings_api() -> SettingsAPI:
    if _settings_api is None:
        raise HTTPException(status_code=503, detail="Settings API not initialized")
    return _settings_api


class SettingsAPI(SettingsAPITransactions):
    """Settings API handler."""

    def __init__(
        self,
        settings_store: SettingsStoreProtocol,
        dynamic_config: DynamicConfigProtocol,
        config: object | None = None,
        reload_runtime_services: ReloadRuntimeServices | None = None,
        llm_client_provider: ClientProvider | None = None,
        tts_client_provider: ClientProvider | None = None,
        settings_history_store: SettingsHistoryStore | None = None,
    ):
        self.settings_store: SettingsStoreProtocol = settings_store
        self.dynamic_config: DynamicConfigProtocol = dynamic_config
        self.config: object | None = config
        self.reload_runtime_services: ReloadRuntimeServices | None = reload_runtime_services
        self.llm_client_provider: ClientProvider | None = llm_client_provider
        self.tts_client_provider: ClientProvider | None = tts_client_provider
        # Snapshots survive restarts so rollback keeps working after a reload.
        self._settings_history = (
            settings_history_store if settings_history_store is not None else SettingsHistoryStore()
        )
        self._pending_runtime_reload: set[str] = set()
        self._pending_runtime_updates: dict[str, object] = {}
        self._runtime_reload_task: asyncio.Task[None] | None = None
        self._store_lock = asyncio.Lock()
        self._commit_lock = asyncio.Lock()
        # The reload callback consumes the shared runtime config. Keep its
        # target stable across awaits without blocking status queries.
        self._runtime_lock = asyncio.Lock()
        self._reload_revision = 0
        self._reload_status: dict[str, RuntimeReloadSection] = {}

    def set_client_providers(self, llm_provider: ClientProvider, tts_provider: ClientProvider) -> None:
        self.llm_client_provider = llm_provider
        self.tts_client_provider = tts_provider

    def init_api(self) -> None:
        global _settings_api
        self._apply_persisted_runtime_config()
        _settings_api = self

    async def test_llm_connection(self) -> dict[str, object]:
        llm_client = self.llm_client_provider() if self.llm_client_provider is not None else None
        if not llm_client:
            return {"ok": False, "message": "LLM client not initialized"}
        return await llm_client.test_connection()

    async def get_llm_status(self) -> dict[str, object]:
        llm_client = self.llm_client_provider() if self.llm_client_provider is not None else None
        if not llm_client:
            return {
                "available": False,
                "preconnect_running": False,
                "message": "LLM client not initialized",
                "last_preconnect_error": "LLM client not initialized",
            }
        snapshot_provider = getattr(llm_client, "status_snapshot", None)
        if callable(snapshot_provider):
            try:
                snapshot = snapshot_provider()
            except Exception as exc:
                return {
                    "available": False,
                    "preconnect_running": False,
                    "message": f"LLM status error: {exc}",
                    "last_preconnect_error": f"LLM status error: {exc}",
                }
            if isinstance(snapshot, dict):
                return cast(dict[str, object], snapshot)
        return {
            "available": True,
            "preconnect_running": False,
            "message": "LLM preconnect status unavailable",
            "last_preconnect_error": None,
        }

    async def list_llm_models(self, request: dict[str, object]) -> dict[str, object]:
        settings = await self._validated_settings_dump_async()
        llm_settings = cast(dict[str, object], settings.get("llm", {}))
        raw_base_url = str(request.get("base_url") if request.get("base_url") is not None else llm_settings.get("base_url", ""))
        provider = normalize_llm_provider(request.get("provider") if request.get("provider") is not None else llm_settings.get("provider", ""), raw_base_url)
        base_url = normalize_llm_base_url(raw_base_url, provider)
        requested_api_key = request.get("api_key")
        current_provider = normalize_llm_provider(llm_settings.get("provider", ""), str(llm_settings.get("base_url", "")))
        current_base_url = normalize_llm_base_url(str(llm_settings.get("base_url", "")), current_provider)
        same_connection = (provider, base_url) == (current_provider, current_base_url)
        api_key = str(
            llm_settings.get("api_key", "")
            if requested_api_key in {None, SETTINGS_SECRET_MASK, ""} and same_connection
            else ""
            if requested_api_key in {None, SETTINGS_SECRET_MASK, ""}
            else requested_api_key
        )
        timeout_value = request.get("timeout") if request.get("timeout") is not None else llm_settings.get("timeout", 30.0)

        if not base_url:
            return {"ok": False, "models": [], "message": "LLM Base URL is required"}

        try:
            timeout = float(str(timeout_value))
        except (TypeError, ValueError):
            timeout = 30.0

        try:
            models = await fetch_available_models(base_url, api_key, timeout, provider)
        except LlmCredentialError as exc:
            return {"ok": False, "models": [], "message": redact_error_text(str(exc), secrets=[api_key])}
        except UnicodeError:
            # A non-ASCII credential or endpoint can never be encoded into an
            # HTTP request; report it as a configuration problem instead of
            # surfacing the raw codec failure.
            return {
                "ok": False,
                "models": [],
                "message": "LLM request failed: the configured LLM API key or Base URL cannot be encoded for HTTP; please re-enter the LLM API key",
            }
        except ValueError as exc:
            return {"ok": False, "models": [], "message": redact_error_text(str(exc), secrets=[api_key])}
        except httpx.HTTPStatusError as exc:
            body_text = redact_error_text(exc.response.text, limit=200, secrets=[api_key])
            return {
                "ok": False,
                "models": [],
                "message": f"LLM API {exc.response.status_code}: {body_text}",
            }
        except httpx.RequestError as exc:
            detail = redact_error_text(str(exc), secrets=[api_key]).strip()
            if isinstance(exc, httpx.TimeoutException):
                message = "获取模型列表超时，请检查服务地址和网络连接"
            elif isinstance(exc, httpx.ConnectError):
                message = "无法连接模型服务，请检查服务地址、域名解析和网络连接"
            else:
                message = f"获取模型列表失败（{type(exc).__name__}）"
            if detail:
                message = f"{message}：{detail}"
            return {"ok": False, "models": [], "message": message}

        return {
            "ok": True,
            "models": models,
            "count": len(models),
            "message": "Models loaded" if models else "No models returned by upstream",
        }

    async def test_tts_connection(self) -> dict[str, object]:
        tts_client = self.tts_client_provider() if self.tts_client_provider is not None else None
        if not tts_client:
            return {"ok": False, "message": "TTS client not initialized"}
        return await tts_client.test_connection()

    async def test_svc_connection(self) -> dict[str, object]:
        settings = await self._validated_settings_dump_async()
        svc_settings = cast(dict[str, object], settings.get("svc", {}))
        provider = str(svc_settings.get("provider", "")).strip().lower() or "soulx-service"

        def result(ready: bool = False, *, reachable: bool = False, **details: object) -> dict[str, object]:
            return {"ok": ready, "ready": ready, "reachable": reachable, **details}

        if provider in {"disabled", "none", "off"}:
            return result(message="SVC is disabled")
        if provider != "soulx-service":
            return result(message=f"Unsupported SVC provider: {provider}")

        base_url = str(svc_settings.get("base_url", "")).strip().rstrip("/")
        if not base_url:
            return result(message="SVC Base URL is required")
        # Only the configured SoulX loopback literal gets the local-service
        # exception. Private DNS targets and redirects to other origins do not.
        try:
            parsed = urlsplit(base_url if "://" in base_url else f"http://{base_url}")
            allow_loopback = parsed.hostname in {"127.0.0.1", "::1"}
            base_url = _safe_probe_url(base_url, allow_loopback=allow_loopback)
        except ValueError as exc:
            return result(message=str(exc))
        origin = urlsplit(base_url)
        health_url = origin._replace(path=origin.path.rstrip("/").removesuffix("/convert") + "/health").geturl()

        try:
            raw_timeout = svc_settings.get("timeout", 120)
            configured_timeout = float(raw_timeout) if isinstance(raw_timeout, (int, float, str)) and not isinstance(raw_timeout, bool) else 120.0
        except (TypeError, ValueError):
            configured_timeout = 120.0
        probe_timeout = max(1.0, min(configured_timeout, 10.0))
        reachable = False
        try:
            async with httpx.AsyncClient(timeout=probe_timeout, follow_redirects=False) as client:
                response = await client.get(health_url)
                reachable = True
                for _ in range(3):
                    if response.status_code not in {301, 302, 303, 307, 308}:
                        break
                    location = response.headers.get("location")
                    if not location:
                        break
                    next_url = urljoin(str(response.url), location)
                    target = urlsplit(next_url)
                    same_origin = (target.scheme, target.hostname, target.port) == (origin.scheme, origin.hostname, origin.port)
                    next_url = _safe_probe_url(next_url, allow_loopback=allow_loopback and same_origin)
                    response = await client.get(next_url)
        except (httpx.RequestError, ValueError) as exc:
            return result(reachable=reachable, message=f"SVC health probe failed: {exc}")

        if not 200 <= response.status_code < 300:
            return result(
                reachable=True,
                status_code=response.status_code,
                message=f"SVC health endpoint returned HTTP {response.status_code}",
            )
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if not isinstance(payload, dict) or payload.get("provider") != provider or not isinstance(payload.get("ok"), bool):
            return result(reachable=True, status_code=response.status_code, message="SVC health response has an invalid schema")
        ready = payload["ok"] is True and payload.get("ready", True) is True
        return result(
            ready,
            reachable=True,
            status_code=response.status_code,
            message="SVC service ready" if ready else "SVC service is not ready",
        )

    async def warmup_tts(self) -> dict[str, object]:
        tts_client = self.tts_client_provider() if self.tts_client_provider is not None else None
        if not tts_client:
            return {
                "ok": False,
                "queued": False,
                "message": "TTS client not initialized",
                "runtime": await self.get_tts_status(),
            }

        warmup = getattr(tts_client, "warmup", None)
        if not callable(warmup):
            return {
                "ok": False,
                "queued": False,
                "message": "TTS warmup is not supported by the active TTS client",
                "runtime": await self.get_tts_status(),
            }

        try:
            warmup_async = cast(Callable[..., Awaitable[bool]], warmup)
            queued = await warmup_async(background=True)
        except Exception as exc:
            return {
                "ok": False,
                "queued": False,
                "message": f"TTS warmup failed: {exc}",
                "runtime": await self.get_tts_status(),
            }

        runtime = await self.get_tts_status()
        return {
            "ok": bool(queued),
            "queued": bool(queued),
            "message": "TTS warmup queued" if queued else "TTS warmup was not queued",
            "runtime": runtime,
        }

    async def get_tts_status(self) -> dict[str, object]:
        tts_client = self.tts_client_provider() if self.tts_client_provider is not None else None
        if not tts_client:
            return {
                "provider": "genie-tts",
                "available": False,
                "loading": False,
                "warming_up": False,
                "warmup_running": False,
                "warmup_done": False,
                "message": "TTS client not initialized",
                "last_error": "TTS client not initialized",
                "capabilities": resolve_tts_provider_capabilities("genie-tts"),
            }
        snapshot_provider = getattr(tts_client, "status_snapshot", None)
        if callable(snapshot_provider):
            try:
                snapshot = snapshot_provider()
            except Exception as exc:
                return {
                    "provider": "genie-tts",
                    "available": False,
                    "loading": False,
                    "warming_up": False,
                    "warmup_running": False,
                    "warmup_done": False,
                    "message": f"TTS status error: {exc}",
                    "last_error": f"TTS status error: {exc}",
                    "capabilities": resolve_tts_provider_capabilities("genie-tts"),
                }
            if isinstance(snapshot, dict):
                return cast(dict[str, object], snapshot)
        return {
            "provider": "genie-tts",
            "available": True,
            "loading": False,
            "warming_up": False,
            "warmup_running": False,
            "warmup_done": False,
            "message": "TTS status unavailable",
            "last_error": None,
            "capabilities": resolve_tts_provider_capabilities("genie-tts"),
        }

    async def discover_local_services(self) -> dict[str, object]:
        return await discover_local_runtime_candidates()


SettingsAPIDependency = Annotated[SettingsAPI, Depends(get_settings_api)]
SettingBody = Annotated[object, Body(...)]


@router.get("/", response_model=PersistedSettingsSchema)
async def get_all_settings(api: SettingsAPIDependency):
    return await api.get_all_settings()


@router.get("/metadata", response_model=SettingsMetadataResponse)
async def get_metadata(api: SettingsAPIDependency):
    return await api.get_metadata()


@router.post("/credentials/reload")
async def reload_provider_credentials(request: Request, api: SettingsAPIDependency):
    """Hot reload vault credentials for an externally managed backend.

    This endpoint requires the backend token even for loopback callers. Values
    are validated by SettingsStore and remain in memory only; they are never
    persisted or logged.
    """
    backend_token = os.getenv("YUIZAKI_BACKEND_API_TOKEN", "").strip()
    allowed, message = verify_backend_api_authorization(
        request.headers.get("authorization"),
        backend_token,
        request.headers.get("x-yuizaki-backend-token"),
        client_host=None,
    )
    if not allowed:
        raise HTTPException(status_code=401, detail=message)
    try:
        payload = await request.json()
    except (ValueError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail="invalid JSON payload") from exc
    if not isinstance(payload, dict) or set(payload) != {"credentials"} or not isinstance(payload["credentials"], dict):
        raise HTTPException(status_code=400, detail="credentials object is required")
    credentials = payload["credentials"]
    try:
        changed = await api.reload_provider_credentials(credentials)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"ok": True, "changed": changed}


@router.get("/history", response_model=SettingsHistoryResponse)
async def get_history(api: SettingsAPIDependency, key: str | None = None, limit: int = 10):
    return await api.get_change_history(key, limit)


@router.delete("/history", response_model=SettingsMutationResponse)
async def clear_history(api: SettingsAPIDependency):
    return await api.clear_history()


@router.post("/test/llm")
async def test_llm_connection(api: SettingsAPIDependency):
    return await api.test_llm_connection()


@router.post("/llm/models")
async def list_llm_models(request: dict[str, object], api: SettingsAPIDependency):
    return await api.list_llm_models(request)


@router.get("/llm/status")
async def get_llm_status(api: SettingsAPIDependency):
    return await api.get_llm_status()


@router.post("/test/tts")
async def test_tts_connection(api: SettingsAPIDependency):
    return await api.test_tts_connection()


@router.post("/test/svc")
async def test_svc_connection(api: SettingsAPIDependency):
    return await api.test_svc_connection()


@router.get("/tts/status")
async def get_tts_status(api: SettingsAPIDependency):
    return await api.get_tts_status()


@router.get("/tts/characters")
async def get_tts_characters():
    return {"characters": discover_genie_tts_characters()}


@router.post("/tts/warmup")
async def warmup_tts(api: SettingsAPIDependency):
    return await api.warmup_tts()


@router.get("/local-discovery")
async def discover_local_services(api: SettingsAPIDependency):
    return await api.discover_local_services()


@router.post("/rollback", response_model=SettingsRollbackResponse)
async def rollback_changes(api: SettingsAPIDependency, steps: int = 1):
    return await api.rollback_changes(steps)


@router.get("/runtime/status", response_model=RuntimeReloadStatusResponse)
async def get_runtime_reload_status(api: SettingsAPIDependency):
    return await api.get_runtime_reload_status()


@router.post("/runtime/retry", response_model=RuntimeReloadStatusResponse)
async def retry_runtime_reload(request: RuntimeReloadRetryRequest, api: SettingsAPIDependency):
    return await api.retry_runtime_reload(request.targets)


@router.get("/{key}", response_model=SettingValueResponse)
async def get_setting(key: str, api: SettingsAPIDependency):
    return await api.get_setting(key)


@router.post("/{key}", response_model=SettingsSaveResponse)
async def set_setting(key: str, value: SettingBody, api: SettingsAPIDependency):
    return await api.set_setting(key, value)


@router.patch("/", response_model=SettingsSaveResponse)
async def update_settings(updates: dict[str, object], api: SettingsAPIDependency):
    return await api.update_settings(updates)


@router.delete("/{key}", response_model=SettingsMutationResponse)
async def delete_setting(key: str, api: SettingsAPIDependency):
    return await api.delete_setting(key)
