"""Assemble configuration, account, bridge, and delivery routes for connectors."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Callable, Collection
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from modules.system.message_connectors import MessageConnectorError, MessageConnectorRegistry
from modules.system.qq_bridge import QqBridgeError

from routes.connector_delivery_routes import (
    MAX_CONNECTOR_BODY_BYTES as MAX_CONNECTOR_BODY_BYTES,
    _message_from_snapshot as _message_from_snapshot,
    _message_snapshot as _message_snapshot,
    register_connector_delivery_routes,
)
from routes.connector_recovery import ConnectorRecoveryController as ConnectorRecoveryController

LOGGER = logging.getLogger(__name__)
ACTIVITY_LOGGER = logging.getLogger("yuizaki.activity")


def create_message_connector_router(
    *,
    registry_provider: Callable[[], MessageConnectorRegistry],
    turn_service_provider: Callable[[], Any],
    active_workspace_id_provider: Callable[[], str],
    delivery_store_provider: Callable[[], Any] | None = None,
    fast_ack_connectors: Collection[str] | None = None,
    recovery_interval_seconds: float | None = None,
    recovery_metrics_path: str | Path | None = None,
    wall_clock: Callable[[], float] | None = None,
    qq_bridge_provider: Callable[[], Any] | None = None,
) -> APIRouter:
    router = APIRouter(tags=["connectors"])
    @router.get("/api/system/connectors/{connector_id}/config")
    async def connector_config(connector_id: str) -> JSONResponse:
        snapshot = registry_provider().config_snapshot(connector_id)
        if snapshot is None:
            return JSONResponse({"ok": False, "error": "unknown_connector"}, status_code=404)
        return JSONResponse(snapshot)

    @router.put("/api/system/connectors/{connector_id}/config")
    async def update_connector_config(connector_id: str, request: Request) -> JSONResponse:
        try:
            payload = await request.json()
        except (UnicodeDecodeError, json.JSONDecodeError):
            return JSONResponse({"ok": False, "error": "invalid_json"}, status_code=400)
        if not isinstance(payload, dict):
            return JSONResponse({"ok": False, "error": "payload_must_be_object"}, status_code=400)
        allowed = {
            "enabled", "botToken", "webhookSecret", "publicKey",
            "accountMode", "bridgeUrl", "bridgeProtocol", "bridgeToken",
            "clearBotToken", "clearWebhookSecret", "clearPublicKey",
            "clearBridgeUrl", "clearBridgeProtocol", "clearBridgeToken",
        }
        if connector_id.strip().lower() == "qq":
            allowed.update({
                "mentionRequired", "prefixes", "allowedUsers", "allowedGroups",
                "ratePerMinute", "maxConcurrent",
            })
        if set(payload) - allowed:
            return JSONResponse({"ok": False, "error": "unknown_fields"}, status_code=422)
        if "enabled" in payload and not isinstance(payload["enabled"], bool):
            return JSONResponse({"ok": False, "error": "enabled_must_be_boolean"}, status_code=422)
        try:
            snapshot = registry_provider().update_config(connector_id, payload)
        except MessageConnectorError as exc:
            return JSONResponse({"ok": False, "error": exc.code, "message": str(exc)}, status_code=422)
        if snapshot is None:
            return JSONResponse({"ok": False, "error": "unknown_connector"}, status_code=404)
        if "enabled" in payload:
            ACTIVITY_LOGGER.info("Connector %s %s", connector_id, "enabled" if payload["enabled"] else "disabled")
        else:
            ACTIVITY_LOGGER.info("Connector %s configuration updated", connector_id)
        return JSONResponse({"ok": True, "config": snapshot})

    @router.post("/api/system/connectors/{connector_id}/probe")
    async def probe_connector(connector_id: str) -> JSONResponse:
        """Run a provider health check without sending a message or changing state."""
        try:
            result = await asyncio.to_thread(registry_provider().probe, connector_id)
        except MessageConnectorError as exc:
            return JSONResponse({"ok": False, "error": exc.code, "message": str(exc)}, status_code=exc.status_code)
        except (OSError, RuntimeError, TypeError, ValueError):
            return JSONResponse({"ok": False, "error": "probe_failed", "message": "Connector probe failed"}, status_code=502)
        return JSONResponse(result)

    @router.get("/api/system/connectors/{connector_id}/account")
    async def connector_account(connector_id: str) -> JSONResponse:
        snapshot = registry_provider().account_status(connector_id)
        if snapshot is None:
            return JSONResponse({"ok": False, "error": "account_binding_not_supported"}, status_code=404)
        return JSONResponse({"ok": True, "account": snapshot})

    @router.post("/api/system/connectors/{connector_id}/account/login")
    async def login_connector_account(connector_id: str) -> JSONResponse:
        registry = registry_provider()
        try:
            snapshot = await asyncio.to_thread(registry.login_account, connector_id)
        except MessageConnectorError as exc:
            return JSONResponse({"ok": False, "error": exc.code, "message": str(exc), "account": registry.account_status(connector_id)}, status_code=exc.status_code)
        ACTIVITY_LOGGER.info("Connector %s account login requested", connector_id)
        return JSONResponse({"ok": True, "account": snapshot})

    @router.get("/api/system/connectors/{connector_id}/account/status")
    async def refresh_connector_account_status(connector_id: str) -> JSONResponse:
        registry = registry_provider()
        snapshot = await asyncio.to_thread(registry.refresh_account_status, connector_id)
        return JSONResponse({"ok": True, "account": snapshot}) if snapshot is not None else JSONResponse({"ok": False, "error": "account_binding_not_supported"}, status_code=404)

    @router.post("/api/system/connectors/{connector_id}/account/logout")
    async def logout_connector_account(connector_id: str) -> JSONResponse:
        registry = registry_provider()
        try:
            snapshot = await asyncio.to_thread(registry.logout_account, connector_id)
        except MessageConnectorError as exc:
            return JSONResponse({"ok": False, "error": exc.code, "message": str(exc)}, status_code=exc.status_code)
        if snapshot is not None:
            ACTIVITY_LOGGER.info("Connector %s account logged out", connector_id)
        return JSONResponse({"ok": True, "account": snapshot}) if snapshot is not None else JSONResponse({"ok": False, "error": "account_binding_not_supported"}, status_code=404)

    @router.delete("/api/system/connectors/{connector_id}/account")
    async def unbind_connector_account(connector_id: str) -> JSONResponse:
        registry = registry_provider()
        try:
            snapshot = await asyncio.to_thread(registry.unbind_account, connector_id)
        except MessageConnectorError as exc:
            return JSONResponse({"ok": False, "error": exc.code, "message": str(exc)}, status_code=exc.status_code)
        if snapshot is None:
            return JSONResponse({"ok": False, "error": "account_binding_not_supported"}, status_code=404)
        ACTIVITY_LOGGER.info("Connector %s account unbound", connector_id)
        return JSONResponse({"ok": True, "account": snapshot, "config": registry.config_snapshot(connector_id)})

    # ---------------------------------------------------------------- bridge
    # The managed bridge removes the "install and wire a OneBot server yourself"
    # step. It is QQ-only and downloads a third-party client after an explicit
    # risk acknowledgement; nothing here enables a connector on its own.
    def _bridge() -> Any:
        bridge = qq_bridge_provider() if qq_bridge_provider is not None else None
        if bridge is None:
            raise QqBridgeError("qq_bridge_unavailable", "内置桥管理器不可用", status_code=503)
        return bridge

    def _bridge_error(exc: QqBridgeError) -> JSONResponse:
        return JSONResponse(
            {"ok": False, "error": exc.code, "message": str(exc)},
            status_code=exc.status_code,
        )

    def _wire_connector_config(bridge: Any) -> dict[str, Any] | None:
        """Point the QQ connector at the managed bridge and enable it."""
        status = bridge.status()
        if not status.get("running") or not status.get("bridgeUrl"):
            return registry_provider().config_snapshot("qq")
        token = str(getattr(bridge, "current_token", "") or "")
        try:
            return registry_provider().update_config("qq", {
                "accountMode": "personal_bridge",
                "bridgeUrl": status["bridgeUrl"],
                "bridgeProtocol": "onebot11",
                "bridgeToken": token,
                "enabled": True,
            })
        except MessageConnectorError as exc:
            LOGGER.warning("QQ bridge auto-wiring failed: %s", exc.code)
            return registry_provider().config_snapshot("qq")

    @router.get("/api/system/connectors/qq/bridge")
    async def qq_bridge_status() -> JSONResponse:
        try:
            return JSONResponse({"ok": True, "bridge": await asyncio.to_thread(_bridge().status)})
        except QqBridgeError as exc:
            return _bridge_error(exc)

    @router.post("/api/system/connectors/qq/bridge/install")
    async def qq_bridge_install(request: Request) -> JSONResponse:
        try:
            payload = await request.json()
        except (UnicodeDecodeError, json.JSONDecodeError):
            payload = {}
        accept_risk = bool(payload.get("acceptRisk")) if isinstance(payload, dict) else False
        try:
            bridge = _bridge()
            status = await asyncio.to_thread(bridge.install, accept_risk=accept_risk)
            return JSONResponse({"ok": True, "bridge": status})
        except QqBridgeError as exc:
            return _bridge_error(exc)

    @router.put("/api/system/connectors/qq/bridge/sign-server")
    async def qq_bridge_sign_server(request: Request) -> JSONResponse:
        """Set the sign server this QQ protocol version requires to log in."""
        try:
            payload = await request.json()
        except (UnicodeDecodeError, json.JSONDecodeError):
            payload = {}
        try:
            bridge = _bridge()
            status = await asyncio.to_thread(bridge.set_sign_server, str((payload or {}).get("url") or ""))
            return JSONResponse({"ok": True, "bridge": status})
        except QqBridgeError as exc:
            return _bridge_error(exc)

    @router.post("/api/system/connectors/qq/bridge/start")
    async def qq_bridge_start() -> JSONResponse:
        try:
            bridge = _bridge()
            status = await asyncio.to_thread(bridge.start)
            config = await asyncio.to_thread(_wire_connector_config, bridge)
            return JSONResponse({"ok": True, "bridge": status, "config": config})
        except QqBridgeError as exc:
            return _bridge_error(exc)

    @router.post("/api/system/connectors/qq/bridge/stop")
    async def qq_bridge_stop() -> JSONResponse:
        try:
            bridge = _bridge()
            status = await asyncio.to_thread(bridge.stop)
            registry_provider().update_config("qq", {"enabled": False})
            return JSONResponse({"ok": True, "bridge": status})
        except QqBridgeError as exc:
            return _bridge_error(exc)

    @router.post("/api/system/connectors/qq/bridge/logout")
    async def qq_bridge_logout() -> JSONResponse:
        try:
            bridge = _bridge()
            status = await asyncio.to_thread(bridge.logout)
            registry_provider().update_config("qq", {"enabled": False, "clearBridgeUrl": True, "clearBridgeToken": True})
            return JSONResponse({"ok": True, "bridge": status})
        except QqBridgeError as exc:
            return _bridge_error(exc)

    register_connector_delivery_routes(
        router,
        registry_provider=registry_provider,
        turn_service_provider=turn_service_provider,
        active_workspace_id_provider=active_workspace_id_provider,
        delivery_store_provider=delivery_store_provider,
        fast_ack_connectors=fast_ack_connectors,
        recovery_interval_seconds=recovery_interval_seconds,
        recovery_metrics_path=recovery_metrics_path,
        wall_clock=wall_clock,
    )
    return router


__all__ = ["MAX_CONNECTOR_BODY_BYTES", "ConnectorRecoveryController", "create_message_connector_router"]
