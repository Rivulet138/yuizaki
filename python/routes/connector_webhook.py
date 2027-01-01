"""Webhook admission, deferred acknowledgement, and turn dispatch."""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Callable, Mapping
from typing import Any, Protocol
from urllib.error import HTTPError

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from modules.system.message_connectors import (
    ConnectorMessage,
    MessageConnectorError,
    MessageConnectorRegistry,
)

from routes.connector_delivery_payloads import (
    LOGGER,
    MAX_CONNECTOR_BODY_BYTES,
    _delivery_definitely_failed,
    _delivery_succeeded,
    _message_snapshot,
    _public_delivery,
    _safe_delivery_failure_reason,
    _turn_request,
    _unknown_delivery_response,
)


class QQAdmission(Protocol):
    def __call__(
        self, message: ConnectorMessage, *, replay: bool, reserve: bool = True,
    ) -> tuple[bool, bool]: ...


async def _read_limited_body(request: Request) -> bytes | None:
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_CONNECTOR_BODY_BYTES:
            return None
    return bytes(body)


def register_connector_webhook(
    router: APIRouter,
    *,
    registry_provider: Callable[[], MessageConnectorRegistry],
    turn_service_provider: Callable[[], Any],
    active_workspace_id_provider: Callable[[], str],
    delivery_store_provider: Callable[[], Any] | None,
    fast_ack: frozenset[str],
    active_tasks: dict[str, asyncio.Task[JSONResponse]],
    active_phases: dict[str, str],
    active_event_ids: dict[str, str],
    qq_recent_events: dict[str, tuple[str, float]],
    qq_inflight: set[str],
    admit_qq: QQAdmission,
) -> None:
    @router.post("/api/system/connectors/{connector_id}/webhook")
    async def receive_connector_webhook(connector_id: str, request: Request) -> JSONResponse:
        connector_id = connector_id.strip().lower()
        if connector_id not in {"telegram", "discord", "qq", "wechat"}:
            return JSONResponse({"ok": False, "error": "unknown_connector"}, status_code=404)
        registry = registry_provider()
        received_at = registry.current_time()
        content_length = request.headers.get("content-length")
        try:
            if content_length is not None:
                declared_length = int(content_length)
                if declared_length < 0:
                    return JSONResponse({"ok": False, "error": "invalid_content_length"}, status_code=400)
                if declared_length > MAX_CONNECTOR_BODY_BYTES:
                    return JSONResponse({"ok": False, "error": "payload_too_large"}, status_code=413)
        except ValueError:
            return JSONResponse({"ok": False, "error": "invalid_content_length"}, status_code=400)
        raw_body = await _read_limited_body(request)
        if raw_body is None:
            return JSONResponse({"ok": False, "error": "payload_too_large"}, status_code=413)
        payload: dict[str, Any] = {}
        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return JSONResponse({"ok": False, "error": "invalid_json"}, status_code=400)
        if not isinstance(payload, dict):
            return JSONResponse({"ok": False, "error": "payload_must_be_object"}, status_code=400)
        # Discord requires a PING response before the endpoint can be enabled.
        if connector_id == "discord" and payload.get("type") == 1:
            if not registry.verify_request(connector_id, request.headers, raw_body, dict(request.query_params)):
                return JSONResponse({"ok": False, "error": "invalid_signature"}, status_code=401)
            return JSONResponse({"type": 1})
        if not registry.is_enabled(connector_id):
            return JSONResponse({"ok": False, "error": "connector_disabled"}, status_code=409)
        if not registry.verify_request(connector_id, request.headers, raw_body, dict(request.query_params)):
            return JSONResponse({"ok": False, "error": "invalid_webhook_auth"}, status_code=401)
        try:
            message = registry.parse(connector_id, payload, received_at=received_at)
        except MessageConnectorError as exc:
            return JSONResponse({"ok": False, "error": exc.code, "message": str(exc)}, status_code=exc.status_code)
        if message is None:
            return JSONResponse({"ok": True, "accepted": False, "reason": "unsupported_event"})
        if not registry.is_allowlisted(message):
            return JSONResponse({"ok": True, "accepted": False, "reason": "not_allowlisted"})
        request_id = f"connector:{connector_id}:{message.event_id}"
        task_key = f"{connector_id}:{message.event_id}"
        canonical_task = active_tasks.get(task_key)
        if canonical_task is not None and not canonical_task.done():
            duplicate_store = delivery_store_provider() if delivery_store_provider is not None else None
            if connector_id in fast_ack and duplicate_store is not None:
                return JSONResponse({
                    "ok": True,
                    "accepted": True,
                    "queued": True,
                    "duplicate": True,
                    "event_id": message.event_id,
                    "session_id": message.session_id,
                    "delivery": _public_delivery(
                        duplicate_store.connector_delivery(request_id)
                    ),
                })
            if connector_id == "discord":
                return JSONResponse({"type": 5, "data": {"allowed_mentions": {"parse": []}}})
            try:
                return await asyncio.shield(canonical_task)
            except asyncio.CancelledError:
                return JSONResponse({"ok": False, "error": "connector_event_cancelled"}, status_code=409)
        delivery_store = delivery_store_provider() if delivery_store_provider is not None else None
        existing_delivery = delivery_store.connector_delivery(request_id) if delivery_store is not None else None
        if (
            delivery_store is not None
            and existing_delivery is not None
            and existing_delivery.get("status") == "processing"
        ):
            delivery_store.recover_stale_connector_turn(request_id)
            existing_delivery = delivery_store.connector_delivery(request_id)
            if existing_delivery is not None and existing_delivery.get("status") == "processing":
                if connector_id == "discord":
                    return JSONResponse({"type": 5, "data": {"allowed_mentions": {"parse": []}}})
                return JSONResponse({
                    "ok": False,
                    "error": "connector_event_in_progress",
                    "delivery": _public_delivery(existing_delivery),
                }, status_code=409)
        if delivery_store is not None and existing_delivery is not None:
            existing_event_id = str(existing_delivery.get("event_id") or "")
            if existing_event_id and existing_event_id != message.event_id:
                return JSONResponse({
                    "ok": False,
                    "error": "delivery_key_conflict",
                    "delivery": _public_delivery(existing_delivery),
                }, status_code=409)
            existing_status = str(existing_delivery.get("status") or "").strip().lower()
            if existing_status == "delivered":
                return JSONResponse({
                    "ok": True,
                    "accepted": False,
                    "duplicate": True,
                    "already_sent": True,
                    "event_id": message.event_id,
                    "session_id": message.session_id,
                    "delivery": _public_delivery(existing_delivery),
                })
            if existing_status == "sending":
                return JSONResponse({
                    "ok": False,
                    "accepted": True,
                    "error": "delivery_state_unknown",
                    "outcome": "unknown",
                    "status": "sending",
                    "message": "上次发送的最终结果未知，请先检查平台后再手动重投",
                    "event_id": message.event_id,
                    "session_id": message.session_id,
                    "delivery": _public_delivery(existing_delivery),
                }, status_code=409)
            if existing_status == "failed" and not str(existing_delivery.get("reply_text") or "").strip():
                # A replay must never regenerate a failed turn implicitly;
                # manual retry owns the explicit recovery boundary.
                return JSONResponse({
                    "ok": True,
                    "accepted": True,
                    "queued": False,
                    "duplicate": True,
                    "event_id": message.event_id,
                    "session_id": message.session_id,
                    "delivery": _public_delivery(existing_delivery),
                })
        qq_rate_reserved = False
        admitted, _ = admit_qq(message, replay=existing_delivery is not None, reserve=False)
        if not admitted:
            return JSONResponse({"ok": True, "accepted": False, "reason": "rate_limited"})
        try:
            turn_service = turn_service_provider()
            if turn_service is None:
                if connector_id == "discord":
                    return JSONResponse({
                        "type": 4,
                        "data": {
                            "content": "Yuizaki 暂时不可用，请稍后重试。",
                            "allowed_mentions": {"parse": []},
                        },
                    })
                return JSONResponse({"ok": False, "error": "turn_service_unavailable"}, status_code=503)
            workspace_id = str(active_workspace_id_provider() or "default").strip() or "default"
            turn_request = _turn_request(message, workspace_id)
        except Exception:  # noqa: BLE001
            LOGGER.exception(
                "connector turn setup failed connector=%s event_id=%s request_id=%s",
                connector_id,
                message.event_id,
                request_id,
            )
            registry.record_failure(connector_id, "connector_setup_failed")
            if connector_id == "discord":
                return JSONResponse({
                    "type": 4,
                    "data": {
                        "content": "Yuizaki 暂时不可用，请稍后重试。",
                        "allowed_mentions": {"parse": []},
                    },
                })
            return JSONResponse(
                {"ok": False, "error": "connector_setup_failed", "message": "连接器暂时不可用，请稍后重试"},
                status_code=503,
            )
        _, qq_rate_reserved = admit_qq(message, replay=existing_delivery is not None)
        queued_store = delivery_store
        queued_owner: str | None = None
        queued_pending_created = False
        if (connector_id in fast_ack or connector_id == "discord") and queued_store is not None:
            # Persist the inbound envelope before acknowledging the provider.
            # This is the durable boundary; the async worker is only a
            # continuation and may be recreated by the retry route.
            queued_owner = f"{connector_id}:{message.event_id}:{uuid.uuid4().hex}"
            try:
                queued_pending_created = queued_store.record_connector_turn_pending(
                    request_id,
                    request_id,
                    connector_id,
                    message.event_id,
                    queued_owner,
                    message=_message_snapshot(message, workspace_id=workspace_id),
                )
            except Exception:  # noqa: BLE001
                qq_inflight.discard(task_key)
                if qq_rate_reserved:
                    qq_recent_events.pop(task_key, None)
                LOGGER.exception(
                    "connector durable enqueue failed connector=%s event_id=%s",
                    connector_id,
                    message.event_id,
                )
                registry.record_failure(connector_id, "connector_enqueue_failed")
                return JSONResponse(
                    {"ok": False, "error": "connector_enqueue_failed", "message": "连接器暂时不可用，请稍后重试"},
                    status_code=503,
                )
        async def _run_connector() -> JSONResponse:
            delivery_owner = queued_owner or f"{connector_id}:{message.event_id}:{uuid.uuid4().hex}"
            delivery_key = request_id
            delivery_store = queued_store if queued_store is not None else (
                delivery_store_provider() if delivery_store_provider is not None else None
            )
            delivery_claimed = False
            provider_send_started = False
            turn_pending_created = queued_pending_created

            async def _converge_discord(status: str) -> None:
                if connector_id != "discord":
                    return
                try:
                    await asyncio.to_thread(registry.update_deferred_status, message, status)
                except (MessageConnectorError, OSError, RuntimeError, TypeError, ValueError):
                    LOGGER.warning(
                        "discord deferred response convergence failed event_id=%s status=%s",
                        message.event_id,
                        status,
                    )

            try:
                if delivery_store is not None and not turn_pending_created:
                    turn_pending_created = delivery_store.record_connector_turn_pending(
                        delivery_key,
                        request_id,
                        connector_id,
                        message.event_id,
                        delivery_owner,
                        message=_message_snapshot(message, workspace_id=workspace_id),
                    )
                commit = await turn_service.execute("http", turn_request)
                replayed = bool(getattr(commit, "replayed", False))
                if replayed and qq_rate_reserved:
                    qq_recent_events.pop(task_key, None)
                result = getattr(commit, "result", None)
                turn_outcome = str(getattr(result, "outcome", "") or "").strip().lower()
                if turn_outcome == "cancelled":
                    if delivery_store is not None and turn_pending_created:
                        delivery_store.discard_connector_turn_pending(delivery_key, delivery_owner)
                    await _converge_discord("cancelled")
                    return JSONResponse({
                        "ok": False,
                        "error": "connector_event_cancelled",
                        "outcome": "cancelled",
                        "status": "cancelled",
                    }, status_code=409)
                if turn_outcome == "unknown_effect":
                    if delivery_store is not None and turn_pending_created:
                        delivery_store.discard_connector_turn_pending(delivery_key, delivery_owner)
                    await _converge_discord("unknown")
                    return JSONResponse({
                        "ok": False,
                        "error": "connector_event_state_unknown",
                        "outcome": "unknown",
                        "status": "processing",
                        "message": "事件处理的最终效果未知，未发送外部回复",
                    }, status_code=409)
                if delivery_store is None and replayed:
                    return JSONResponse({
                        "ok": True,
                        "accepted": False,
                        "duplicate": True,
                        "replayed": True,
                        "event_id": message.event_id,
                        "session_id": message.session_id,
                        "turn_id": getattr(getattr(commit, "context", None), "turn_id", turn_request.turn_id),
                        "delivery": {"ok": True, "replayed": True},
                    })
                if delivery_store is not None:
                    reply = str(getattr(result, "reply", "") or "").strip()
                    existing_delivery = delivery_store.connector_delivery(delivery_key)
                    if replayed and existing_delivery is not None and existing_delivery.get("status") == "sending":
                        return JSONResponse({
                            "ok": False,
                            "accepted": True,
                            "error": "delivery_state_unknown",
                            "outcome": "unknown",
                            "status": "sending",
                            "message": "上次发送的最终结果未知，请先检查平台后再手动重投",
                            "event_id": message.event_id,
                            "session_id": message.session_id,
                            "delivery": _public_delivery(existing_delivery),
                        }, status_code=409)
                    delivery_claim = delivery_store.claim_connector_delivery(
                        delivery_key,
                        request_id,
                        connector_id,
                        message.event_id,
                        delivery_owner,
                        message=_message_snapshot(message, workspace_id=workspace_id),
                        reply_text=reply,
                    )
                    if delivery_claim.get("status") == "delivered":
                        return JSONResponse({
                            "ok": True,
                            "accepted": False,
                            "duplicate": True,
                            "replayed": replayed,
                            "event_id": message.event_id,
                            "session_id": message.session_id,
                            "turn_id": getattr(getattr(commit, "context", None), "turn_id", turn_request.turn_id),
                            "delivery": {"ok": True, "replayed": replayed, "already_sent": True},
                        })
                    if delivery_claim.get("status") == "unknown":
                        return _unknown_delivery_response(delivery_store.connector_delivery(delivery_key))
                    if delivery_claim.get("status") == "busy":
                        return JSONResponse({
                            "ok": False,
                            "accepted": True,
                            "event_id": message.event_id,
                            "session_id": message.session_id,
                            "delivery": {"ok": False, "reason": "delivery_in_progress"},
                        }, status_code=409)
                    delivery_claimed = delivery_claim.get("status") == "claimed"
                result = getattr(commit, "result", None)
                reply = str(getattr(result, "reply", "") or "").strip()
                active_phases[task_key] = "sending"
                provider_send_started = True
                try:
                    delivery = await asyncio.to_thread(registry.send_reply, message, reply)
                except HTTPError as exc:
                    if not 400 <= exc.code < 500:
                        raise
                    delivery = {"ok": False, "sent": False, "reason": "provider_rejected"}
                if not _delivery_succeeded(delivery) and not _delivery_definitely_failed(delivery):
                    registry.record_failure(connector_id, "delivery_state_unknown")
                    return _unknown_delivery_response(
                        delivery_store.connector_delivery(delivery_key) if delivery_store is not None else None
                    )
                delivery_ok = bool(reply) and _delivery_succeeded(delivery)
                if not delivery_ok:
                    reason = "empty_reply" if not reply else (
                        _safe_delivery_failure_reason(
                            delivery.get("reason") if isinstance(delivery, Mapping) else None,
                        )
                    )
                    if delivery_store is not None and delivery_claimed:
                        delivery_store.mark_connector_delivery_failed(delivery_key, delivery_owner, reason)
                    registry.record_failure(connector_id, reason)
                    await _converge_discord("failed")
                    return JSONResponse({
                        "ok": False,
                        "accepted": True,
                        "event_id": message.event_id,
                        "session_id": message.session_id,
                        "delivery": {"ok": False, "reason": reason},
                    }, status_code=502)
                if (
                    delivery_store is not None
                    and delivery_claimed
                    and not delivery_store.mark_connector_delivery_sent(delivery_key, delivery_owner)
                ):
                    registry.record_failure(connector_id, "delivery_commit_lost")
                    return JSONResponse({
                        "ok": False,
                        "accepted": True,
                        "error": "delivery_state_unknown",
                        "outcome": "unknown",
                        "status": "sending",
                        "message": "平台可能已经收到回复，但本地未能确认完成状态",
                        "delivery": _public_delivery(delivery_store.connector_delivery(delivery_key)),
                    }, status_code=409)
                registry.record_success(connector_id)
                return JSONResponse({
                    "ok": True,
                    "accepted": True,
                    "event_id": message.event_id,
                    "session_id": message.session_id,
                    "turn_id": getattr(getattr(commit, "context", None), "turn_id", turn_request.turn_id),
                    "reply_sent": True,
                    "delivery": {"ok": True, "provider": connector_id},
                })
            except asyncio.CancelledError:
                if provider_send_started:
                    # A deferred Discord PATCH may still complete too. Do not
                    # race it with a cancellation status PATCH.
                    registry.record_failure(connector_id, "delivery_state_unknown")
                    raise
                if delivery_store is not None and turn_pending_created and not delivery_claimed:
                    delivery_store.discard_connector_turn_pending(delivery_key, delivery_owner)
                registry.record_failure(connector_id, "事件已取消")
                await _converge_discord("cancelled")
                raise
            except Exception:  # noqa: BLE001
                LOGGER.exception(
                    "connector turn failed connector=%s event_id=%s request_id=%s",
                    connector_id,
                    message.event_id,
                    turn_request.request_id,
                )
                if provider_send_started:
                    registry.record_failure(connector_id, "delivery_state_unknown")
                    return _unknown_delivery_response(
                        delivery_store.connector_delivery(delivery_key) if delivery_store is not None else None
                    )
                registry.record_failure(connector_id, "connector_turn_failed")
                if delivery_store is not None and delivery_claimed:
                    delivery_store.mark_connector_delivery_failed(delivery_key, delivery_owner, "connector_turn_failed")
                elif delivery_store is not None:
                    delivery_store.mark_connector_turn_failed(
                        delivery_key,
                        delivery_owner,
                        "connector_turn_failed",
                    )
                await _converge_discord("failed")
                return JSONResponse({"ok": False, "error": "connector_turn_failed", "message": "连接器处理失败，请查看治理面板"}, status_code=502)

        async def _run_admitted_connector() -> JSONResponse:
            try:
                return await _run_connector()
            finally:
                qq_inflight.discard(task_key)

        active_phases[task_key] = "processing"
        active_event_ids[task_key] = message.event_id
        task = asyncio.create_task(_run_admitted_connector())
        if connector_id == "qq":
            # Also release if a task is cancelled before its coroutine starts.
            task.add_done_callback(lambda _completed: qq_inflight.discard(task_key))
        active_tasks[task_key] = task

        def _cleanup(completed: asyncio.Task[JSONResponse]) -> None:
            if active_tasks.get(task_key) is completed:
                active_tasks.pop(task_key, None)
                active_phases.pop(task_key, None)
                active_event_ids.pop(task_key, None)

        # The shielded worker outlives a disconnected HTTP waiter. Keep it
        # discoverable by cancellation, duplicate admission, and recovery.
        task.add_done_callback(_cleanup)
        if connector_id == "discord" or (connector_id in fast_ack and queued_store is not None):
            if connector_id == "discord":
                return JSONResponse({"type": 5, "data": {"allowed_mentions": {"parse": []}}})
            # The pending delivery row is written before this response. The
            # worker continues locally and remains recoverable through retry.
            return JSONResponse({
                "ok": True,
                "accepted": True,
                "queued": True,
                "event_id": message.event_id,
                "session_id": message.session_id,
                "delivery": _public_delivery(
                    queued_store.connector_delivery(request_id) if queued_store is not None else None
                ),
            })
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            return JSONResponse({"ok": False, "error": "connector_event_cancelled"}, status_code=409)
