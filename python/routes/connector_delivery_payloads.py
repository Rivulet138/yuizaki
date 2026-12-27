"""Shared connector delivery payloads and provider outcome handling."""

from __future__ import annotations

import logging
import math
import time
from collections.abc import Mapping
from typing import Any

from fastapi.responses import JSONResponse
from modules.agent.turn_service import SemanticTurnRequest
from modules.system.message_connectors import ConnectorMessage

MAX_CONNECTOR_BODY_BYTES = 512 * 1024
LOGGER = logging.getLogger("routes.connector_api")

# Delivery errors are exposed through the API and durable delivery records.
# Keep these values deliberately opaque: provider exceptions can contain URLs,
# request headers, or credentials.
_SAFE_PROVIDER_FAILURE_REASONS = frozenset({"provider_rejected", "empty_reply"})


def _safe_delivery_failure_reason(value: object, *, fallback: str = "provider_rejected") -> str:
    candidate = str(value or "").strip()
    return candidate if candidate in _SAFE_PROVIDER_FAILURE_REASONS else fallback


def _delivery_succeeded(delivery: object) -> bool:
    if not isinstance(delivery, Mapping) or delivery.get("outcome") == "unknown":
        return False
    status_code = delivery.get("status_code")
    http_ok = type(status_code) is int and 200 <= status_code < 300
    return (
        (delivery.get("ok") is True or ("ok" not in delivery and http_ok))
        and delivery.get("sent", True) is not False
    )


def _delivery_definitely_failed(delivery: object) -> bool:
    if not isinstance(delivery, Mapping) or delivery.get("outcome") == "unknown":
        return False
    if delivery.get("sent") is True:
        return False
    status_code = delivery.get("status_code")
    return (
        delivery.get("sent") is False
        or delivery.get("ok") is False
        or delivery.get("outcome") == "failed"
        or (type(status_code) is int and 400 <= status_code < 500)
    )


def _unknown_delivery_response(row: Mapping[str, Any] | None) -> JSONResponse:
    return JSONResponse({
        "ok": False, "error": "delivery_state_unknown", "outcome": "unknown",
        "status": "sending", "delivery": _public_delivery(row),
    }, status_code=409)


def _message_snapshot(
    message: ConnectorMessage,
    *,
    workspace_id: str | None = None,
) -> dict[str, Any]:
    snapshot = {
        "connector_id": message.connector_id,
        "event_id": message.event_id,
        "session_id": message.session_id,
        "external_user_id": message.external_user_id,
        "conversation_id": message.conversation_id,
        "text": message.text,
        "reply_target": dict(message.reply_target),
        "metadata": dict(message.metadata),
    }
    if workspace_id:
        snapshot["workspace_id"] = workspace_id
    return snapshot


def _message_from_snapshot(payload: Mapping[str, Any]) -> ConnectorMessage:
    target = payload.get("reply_target")
    metadata = payload.get("metadata")
    if not isinstance(target, Mapping):
        raise TypeError("delivery message snapshot is missing reply_target")
    return ConnectorMessage(
        connector_id=str(payload.get("connector_id") or "").strip().lower(),
        event_id=str(payload.get("event_id") or "").strip(),
        session_id=str(payload.get("session_id") or "").strip(),
        external_user_id=str(payload.get("external_user_id") or "unknown").strip(),
        conversation_id=str(payload.get("conversation_id") or "").strip(),
        text=str(payload.get("text") or "").strip(),
        reply_target={str(key): str(value) for key, value in target.items() if value is not None},
        metadata=dict(metadata) if isinstance(metadata, Mapping) else {},
    )


def _public_delivery(
    row: Mapping[str, Any] | None,
    *,
    now: float | None = None,
) -> dict[str, Any] | None:
    if row is None:
        return None
    status = row.get("status")
    lease_expires_at = row.get("claim_expires_at")
    effective_now = time.time() if now is None else now
    lease_expired = lease_expires_at is None or (
        isinstance(lease_expires_at, (int, float))
        and not isinstance(lease_expires_at, bool)
        and math.isfinite(float(lease_expires_at))
        and float(lease_expires_at) <= effective_now
    )
    return {
        key: row.get(key)
        for key in (
            "delivery_key", "idempotency_key", "connector_id", "event_id", "status",
            "attempt_count", "claim_expires_at", "last_error", "updated_at", "delivered_at",
        )
    } | {"resolvable": status == "sending" and lease_expired}


def _turn_request(message: ConnectorMessage, workspace_id: str) -> SemanticTurnRequest:
    request_id = f"connector:{message.connector_id}:{message.event_id}"
    return SemanticTurnRequest(
        session_id=message.session_id,
        workspace_id=workspace_id,
        request_id=request_id,
        turn_id=f"turn:{request_id}",
        messages=[{"role": "user", "content": message.text}],
        extra={
            "source": message.connector_id,
            "source_kind": "external_connector",
            "source_id": message.event_id,
            "invocation_source": f"{message.connector_id}_webhook",
            "conversation_id": message.conversation_id,
            "connector_metadata": dict(message.metadata),
            "owner_agent_id": f"connector.{message.connector_id}",
            "owner_agent_role": "external_connector",
            "route_reason": "Experimental external message connector",
        },
    )
