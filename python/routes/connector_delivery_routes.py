"""Connector delivery lifecycle and event management routes."""

from __future__ import annotations

import asyncio
import json
import math
import time
import uuid
from collections.abc import Callable, Collection, Mapping
from pathlib import Path
from typing import Any
from urllib.error import HTTPError

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from modules.system.message_connectors import ConnectorMessage, MessageConnectorRegistry

from routes.connector_delivery_payloads import (
    LOGGER,
    MAX_CONNECTOR_BODY_BYTES,  # noqa: F401 - compatibility export
    _delivery_definitely_failed,
    _delivery_succeeded,
    _message_from_snapshot,
    _message_snapshot,
    _public_delivery,
    _safe_delivery_failure_reason,
    _turn_request,
    _unknown_delivery_response,
)
from routes.connector_recovery import ConnectorRecoveryController
from routes.connector_webhook import register_connector_webhook


def register_connector_delivery_routes(
    router: APIRouter,
    *,
    registry_provider: Callable[[], MessageConnectorRegistry],
    turn_service_provider: Callable[[], Any],
    active_workspace_id_provider: Callable[[], str],
    delivery_store_provider: Callable[[], Any] | None,
    fast_ack_connectors: Collection[str] | None,
    recovery_interval_seconds: float | None,
    recovery_metrics_path: str | Path | None,
    wall_clock: Callable[[], float] | None,
) -> None:
    fast_ack = frozenset(
        str(item).strip().lower()
        for item in (fast_ack_connectors or ())
        if str(item).strip()
    )
    active_tasks: dict[str, asyncio.Task[JSONResponse]] = {}
    active_phases: dict[str, str] = {}
    active_event_ids: dict[str, str] = {}
    qq_recent_events: dict[str, tuple[str, float]] = {}
    qq_inflight: set[str] = set()
    current_time = wall_clock or time.time

    @router.get("/api/system/connectors/{connector_id}/deliveries")
    @router.get("/api/system/connectors/{connector_id}/events")
    async def list_connector_deliveries(connector_id: str, request: Request) -> JSONResponse:
        store = delivery_store_provider() if delivery_store_provider is not None else None
        if store is None:
            return JSONResponse({"ok": False, "error": "delivery_store_unavailable"}, status_code=503)
        connector_id = connector_id.strip().lower()
        if connector_id not in {"telegram", "discord", "qq", "wechat"}:
            return JSONResponse({"ok": False, "error": "unknown_connector"}, status_code=404)
        # Exact recovery inspection is read-only: do not recover a lease or
        # infer an absent record from the bounded recent-deliveries window.
        if "delivery_key" in request.query_params:
            delivery_key = request.query_params["delivery_key"].strip()
            if not delivery_key or len(delivery_key) > 512:
                return JSONResponse({"ok": False, "error": "invalid_delivery_key"}, status_code=422)
            row = store.connector_delivery(delivery_key)
            if row is not None and row.get("connector_id") != connector_id:
                row = None
            delivery = _public_delivery(row, now=current_time())
            return JSONResponse({
                "ok": True,
                "connector_id": connector_id,
                "delivery_key": delivery_key,
                "found": delivery is not None,
                "status": delivery["status"] if delivery is not None else "unknown",
                "delivery": delivery,
                "external_side_effects": False,
            })
        try:
            limit = int(request.query_params.get("limit", "50"))
        except ValueError:
            return JSONResponse({"ok": False, "error": "invalid_limit"}, status_code=422)
        status = request.query_params.get("status")
        rows = store.list_connector_deliveries(connector_id=connector_id, status=status, limit=limit)
        recovered = False
        for row in rows:
            if row.get("status") != "processing":
                continue
            event_id = str(row.get("event_id") or "")
            task = active_tasks.get(f"{connector_id}:{event_id}")
            if task is None or task.done():
                recovered = store.recover_stale_connector_turn(str(row.get("delivery_key") or "")) or recovered
        if recovered:
            rows = store.list_connector_deliveries(connector_id=connector_id, status=status, limit=limit)
        persisted_keys = {str(row.get("delivery_key") or "") for row in rows}
        active_rows = []
        for task_key, phase in active_phases.items():
            if not task_key.startswith(f"{connector_id}:"):
                continue
            event_id = active_event_ids.get(task_key, "")
            delivery_key = f"connector:{connector_id}:{event_id}"
            if delivery_key in persisted_keys or (status and status != phase):
                continue
            active_rows.append({
                "delivery_key": delivery_key,
                "idempotency_key": delivery_key,
                "connector_id": connector_id,
                "event_id": event_id,
                "status": phase,
                "attempt_count": 0,
                "claim_expires_at": None,
                "last_error": None,
                "updated_at": 0,
                "delivered_at": None,
            })
        # Do not expose credentials or the original message body in governance telemetry.
        recovery_controller = getattr(router, "connector_recovery_controller", None)
        return JSONResponse({
            "ok": True,
            "connector_id": connector_id,
            "items": [*active_rows, *[_public_delivery(row) for row in rows]],
            "recovery": recovery_controller.snapshot() if recovery_controller is not None else None,
        })

    def _admit_qq(message: ConnectorMessage, *, replay: bool, reserve: bool = True) -> tuple[bool, bool]:
        if message.connector_id != "qq":
            return True, False
        # No await between checking and reserving: all ingress paths share
        # this router's event-loop admission, including retry and recovery.
        now = registry_provider().current_time()
        for key, (_session_id, timestamp) in tuple(qq_recent_events.items()):
            if timestamp <= now - 60:
                qq_recent_events.pop(key, None)
        key = f"qq:{message.event_id}"
        config = registry_provider().config_snapshot("qq") or {}
        replay = replay or key in qq_recent_events
        session_count = sum(session_id == message.session_id for session_id, _ in qq_recent_events.values())
        if key in qq_inflight or len(qq_inflight) >= config["maxConcurrent"] or (
            not replay and session_count >= config["ratePerMinute"]
        ):
            return False, False
        if reserve:
            qq_inflight.add(key)
            if not replay:
                qq_recent_events[key] = (message.session_id, now)
        return True, not replay

    @router.post("/api/system/connectors/{connector_id}/deliveries/{delivery_key}/retry")
    async def retry_connector_delivery(connector_id: str, delivery_key: str) -> JSONResponse:
        connector_id = connector_id.strip().lower()
        store = delivery_store_provider() if delivery_store_provider is not None else None
        row = store.connector_delivery(delivery_key) if store is not None else None
        if row is None or row.get("connector_id") != connector_id or row.get("status") == "delivered":
            return await _retry_connector_delivery(connector_id, delivery_key)
        if row.get("status") == "sending":
            return _unknown_delivery_response(row)
        registry = registry_provider()
        if not registry.is_enabled(connector_id):
            return JSONResponse({"ok": False, "error": "connector_disabled"}, status_code=409)
        try:
            message = _message_from_snapshot(json.loads(row.get("message_json") or ""))
        except (TypeError, ValueError, json.JSONDecodeError):
            return JSONResponse({"ok": False, "error": "delivery_not_retryable"}, status_code=422)
        if not registry.is_allowlisted(message):
            return JSONResponse({"ok": True, "accepted": False, "reason": "not_allowlisted"})
        admitted, _ = _admit_qq(message, replay=True)
        if not admitted:
            return JSONResponse({"ok": True, "accepted": False, "reason": "rate_limited"})
        try:
            return await _retry_connector_delivery(connector_id, delivery_key)
        finally:
            if connector_id == "qq":
                qq_inflight.discard(f"qq:{message.event_id}")

    async def _retry_connector_delivery(connector_id: str, delivery_key: str) -> JSONResponse:
        store = delivery_store_provider() if delivery_store_provider is not None else None
        if store is None:
            return JSONResponse({"ok": False, "error": "delivery_store_unavailable"}, status_code=503)
        connector_id = connector_id.strip().lower()
        row = store.connector_delivery(delivery_key)
        if row is None or row.get("connector_id") != connector_id:
            return JSONResponse({"ok": False, "error": "delivery_not_found"}, status_code=404)
        event_id = str(row.get("event_id") or "")
        active_task = active_tasks.get(f"{connector_id}:{event_id}")
        if row.get("status") == "processing" and active_task is not None and not active_task.done():
            return JSONResponse({"ok": False, "error": "delivery_in_progress", "delivery": _public_delivery(row)}, status_code=409)
        if row.get("status") == "processing":
            store.recover_stale_connector_turn(delivery_key)
            row = store.connector_delivery(delivery_key) or row
            if row.get("status") == "processing":
                return JSONResponse({"ok": False, "error": "delivery_in_progress", "delivery": _public_delivery(row)}, status_code=409)
        if row.get("status") == "delivered":
            return JSONResponse({"ok": True, "already_sent": True, "delivery": _public_delivery(row)})
        try:
            snapshot = json.loads(row.get("message_json") or "")
            message = _message_from_snapshot(snapshot)
            reply = str(row.get("reply_text") or "").strip()
            retry_turn = not reply and row.get("last_error") in {
                "connector_turn_failed",
                "connector_turn_exception",
                "connector_turn_interrupted",
                "connector_retry_cancelled",
            }
            if not reply and not retry_turn:
                raise ValueError("delivery reply is unavailable")
        except (TypeError, ValueError, json.JSONDecodeError) as exc:
            return JSONResponse({"ok": False, "error": "delivery_not_retryable", "message": str(exc)}, status_code=422)
        owner = f"manual-retry:{uuid.uuid4().hex}"
        if retry_turn:
            claim = store.claim_connector_turn_retry(delivery_key, owner)
        else:
            claim = store.claim_connector_delivery(
                delivery_key, str(row.get("idempotency_key") or ""), connector_id,
                str(row.get("event_id") or message.event_id), owner,
                message=_message_snapshot(
                    message,
                    workspace_id=str(snapshot.get("workspace_id") or "").strip() or None,
                ),
                reply_text=reply,
            )
        if claim.get("status") == "unknown":
            return _unknown_delivery_response(store.connector_delivery(delivery_key))
        if claim.get("status") == "busy":
            return JSONResponse({"ok": False, "error": "delivery_in_progress", "delivery": _public_delivery(row)}, status_code=409)
        if claim.get("status") == "delivered":
            return JSONResponse({"ok": True, "already_sent": True, "delivery": _public_delivery(store.connector_delivery(delivery_key))})
        if claim.get("status") != "claimed":
            return JSONResponse({"ok": False, "error": "delivery_not_retryable", "delivery": _public_delivery(row)}, status_code=422)
        turn_retry_promoted = False
        provider_send_started = False
        try:
            if retry_turn:
                turn_service = turn_service_provider()
                if turn_service is None:
                    raise RuntimeError("turn_service_unavailable")
                workspace_id = (
                    str(snapshot.get("workspace_id") or "").strip()
                    or str(active_workspace_id_provider() or "default").strip()
                    or "default"
                )
                commit = await turn_service.execute("http", _turn_request(message, workspace_id))
                result = getattr(commit, "result", None)
                outcome = str(getattr(result, "outcome", "") or "").strip().lower()
                if outcome in {"cancelled", "unknown_effect"}:
                    reason = "connector_event_cancelled" if outcome == "cancelled" else "connector_event_state_unknown"
                    store.release_connector_turn_retry(delivery_key, owner, reason)
                    return JSONResponse({
                        "ok": False,
                        "error": reason,
                        "delivery": _public_delivery(store.connector_delivery(delivery_key)),
                    }, status_code=409)
                reply = str(getattr(result, "reply", "") or "").strip()
                if not reply:
                    raise ValueError("empty_reply")
                if not store.promote_connector_turn_retry(delivery_key, owner, reply):
                    raise RuntimeError("delivery_retry_claim_lost")
                turn_retry_promoted = True
            provider_send_started = True
            try:
                delivery = await asyncio.to_thread(registry_provider().send_reply, message, reply)
            except HTTPError as exc:
                if not 400 <= exc.code < 500:
                    raise
                delivery = {"ok": False, "sent": False, "reason": "provider_rejected"}
            if not _delivery_succeeded(delivery) and not _delivery_definitely_failed(delivery):
                registry_provider().record_failure(connector_id, "delivery_state_unknown")
                return _unknown_delivery_response(store.connector_delivery(delivery_key))
            if not _delivery_succeeded(delivery):
                reason = _safe_delivery_failure_reason(
                    delivery.get("reason") if isinstance(delivery, Mapping) else None,
                )
                if not store.mark_connector_delivery_failed(delivery_key, owner, reason):
                    return JSONResponse({
                        "ok": False,
                        "error": "delivery_state_unknown",
                        "delivery": _public_delivery(store.connector_delivery(delivery_key)),
                    }, status_code=409)
                registry_provider().record_failure(connector_id, reason)
                return JSONResponse({"ok": False, "error": "delivery_failed", "delivery": _public_delivery(store.connector_delivery(delivery_key))}, status_code=502)
            if not store.mark_connector_delivery_sent(delivery_key, owner):
                registry_provider().record_failure(connector_id, "delivery_commit_lost")
                return JSONResponse({
                    "ok": False,
                    "error": "delivery_state_unknown",
                    "delivery": _public_delivery(store.connector_delivery(delivery_key)),
                }, status_code=409)
            registry_provider().record_success(connector_id)
            return JSONResponse({"ok": True, "retried": True, "delivery": _public_delivery(store.connector_delivery(delivery_key))})
        except asyncio.CancelledError:
            # Cancelling to_thread does not stop the provider call. Preserve
            # ownership and sending/unknown for every possibly completed send.
            if provider_send_started:
                registry_provider().record_failure(connector_id, "delivery_state_unknown")
            elif retry_turn and not turn_retry_promoted:
                store.release_connector_turn_retry(delivery_key, owner, "connector_retry_cancelled")
            else:
                store.mark_connector_delivery_failed(delivery_key, owner, "connector_retry_cancelled")
            raise
        except Exception:
            LOGGER.exception(
                "connector manual retry failed connector=%s event_id=%s delivery_key=%s",
                connector_id,
                message.event_id,
                delivery_key,
            )
            if provider_send_started:
                registry_provider().record_failure(connector_id, "delivery_state_unknown")
                return _unknown_delivery_response(store.connector_delivery(delivery_key))
            reason = "connector_turn_exception" if retry_turn and not turn_retry_promoted else "connector_provider_exception"
            if retry_turn and not turn_retry_promoted:
                store.release_connector_turn_retry(delivery_key, owner, reason)
            else:
                store.mark_connector_delivery_failed(delivery_key, owner, reason)
            registry_provider().record_failure(connector_id, reason)
            return JSONResponse({"ok": False, "error": "delivery_failed", "delivery": _public_delivery(store.connector_delivery(delivery_key))}, status_code=502)

    @router.post("/api/system/connectors/{connector_id}/events/{event_id}/resolve")
    async def resolve_connector_event(connector_id: str, event_id: str, request: Request) -> JSONResponse:
        """Manually settle an orphaned provider send after external inspection.

        The endpoint is deliberately outcome-only: the operator confirms the
        provider state, while the server refuses to race an active task or an
        unexpired delivery lease.  No automatic retry or effect inference is
        performed here.
        """
        connector_id = connector_id.strip().lower()
        store = delivery_store_provider() if delivery_store_provider is not None else None
        if store is None:
            return JSONResponse({"ok": False, "error": "delivery_store_unavailable"}, status_code=503)
        try:
            payload = await request.json()
        except (UnicodeDecodeError, json.JSONDecodeError):
            return JSONResponse({"ok": False, "error": "invalid_json"}, status_code=400)
        if not isinstance(payload, dict) or set(payload) != {"outcome"}:
            return JSONResponse({"ok": False, "error": "outcome_required"}, status_code=422)
        outcome = payload.get("outcome")
        if outcome not in {"delivered", "failed"}:
            return JSONResponse({"ok": False, "error": "invalid_outcome"}, status_code=422)
        delivery_key = f"connector:{connector_id}:{event_id}"
        resolution_now = current_time()
        row = store.connector_delivery(delivery_key)
        if row is None:
            return JSONResponse({"ok": False, "error": "delivery_not_found"}, status_code=404)
        if row.get("connector_id") != connector_id:
            return JSONResponse({"ok": False, "error": "delivery_not_found"}, status_code=404)
        task = active_tasks.get(f"{connector_id}:{event_id}")
        if task is not None and not task.done():
            return JSONResponse({
                "ok": False,
                "error": "delivery_in_progress",
                "delivery": _public_delivery(row, now=resolution_now),
            }, status_code=409)
        if row.get("status") != "sending":
            if outcome == "delivered" and row.get("status") == "delivered":
                return JSONResponse({"ok": True, "already_resolved": True, "delivery": _public_delivery(row, now=resolution_now)})
            return JSONResponse({"ok": False, "error": "delivery_not_resolvable", "delivery": _public_delivery(row, now=resolution_now)}, status_code=409)
        lease_expires_at = row.get("claim_expires_at")
        if lease_expires_at is not None and (
            isinstance(lease_expires_at, bool)
            or not isinstance(lease_expires_at, (int, float))
            or not math.isfinite(float(lease_expires_at))
        ):
            return JSONResponse({"ok": False, "error": "delivery_lease_invalid", "delivery": _public_delivery(row, now=resolution_now)}, status_code=409)
        if isinstance(lease_expires_at, (int, float)) and float(lease_expires_at) > resolution_now:
            return JSONResponse({"ok": False, "error": "delivery_lease_active", "delivery": _public_delivery(row, now=resolution_now)}, status_code=409)
        resolved = store.resolve_connector_delivery(delivery_key, outcome)
        if not resolved:
            return JSONResponse({"ok": False, "error": "delivery_state_changed", "delivery": _public_delivery(store.connector_delivery(delivery_key), now=resolution_now)}, status_code=409)
        if outcome == "delivered":
            registry_provider().record_success(connector_id)
        else:
            registry_provider().record_failure(connector_id, "manual_resolution_failed")
        return JSONResponse({"ok": True, "resolved": True, "outcome": outcome, "delivery": _public_delivery(store.connector_delivery(delivery_key), now=resolution_now)})

    @router.post("/api/system/connectors/{connector_id}/events/{event_id}/retry")
    async def retry_connector_event(connector_id: str, event_id: str) -> JSONResponse:
        """Retry by provider event id; webhook delivery keys are connector:event_id."""
        key = f"connector:{connector_id.strip().lower()}:{event_id}"
        return await retry_connector_delivery(connector_id, key)

    @router.post("/api/system/connectors/{connector_id}/events/{event_id}/cancel")
    async def cancel_connector_event(connector_id: str, event_id: str) -> JSONResponse:
        connector_id = connector_id.strip().lower()
        key = f"{connector_id}:{event_id}"
        task = active_tasks.get(key)
        if task is None or task.done():
            store = delivery_store_provider() if delivery_store_provider is not None else None
            row = store.connector_delivery(f"connector:{connector_id}:{event_id}") if store is not None else None
            if store is not None and row is not None and row.get("status") == "processing":
                store.recover_stale_connector_turn(f"connector:{connector_id}:{event_id}")
                row = store.connector_delivery(f"connector:{connector_id}:{event_id}")
            if row is not None and row.get("status") == "sending":
                return JSONResponse({
                    "ok": False,
                    "error": "delivery_state_unknown",
                    "outcome": "unknown",
                    "status": "sending",
                    "message": "发送已开始，但当前无法确认最终结果，请先检查平台后再决定是否重投",
                    "delivery": _public_delivery(row),
                }, status_code=409)
            if row is not None and row.get("status") == "delivered":
                return JSONResponse({
                    "ok": False,
                    "error": "cancel_too_late",
                    "outcome": "too_late",
                    "status": "delivered",
                    "message": "回复已经送达，无法取消",
                    "delivery": _public_delivery(row),
                }, status_code=409)
            return JSONResponse({"ok": False, "error": "event_not_running"}, status_code=404)
        phase = active_phases.get(key, "processing")
        if phase == "sending":
            return JSONResponse({
                "ok": False,
                "error": "cancel_too_late",
                "outcome": "too_late",
                "status": "sending",
                "message": "回复已进入平台发送阶段，无法安全取消",
            }, status_code=409)
        task.cancel()
        completed_response: JSONResponse | None = None
        try:
            completed_response = await task
        except asyncio.CancelledError:
            pass
        finally:
            if active_tasks.get(key) is task:
                active_tasks.pop(key, None)
                active_phases.pop(key, None)
                active_event_ids.pop(key, None)
        if completed_response is not None and completed_response.status_code == 409:
            try:
                completed_payload = json.loads(bytes(completed_response.body))
            except (TypeError, ValueError, json.JSONDecodeError):
                completed_payload = None
            if isinstance(completed_payload, Mapping) and completed_payload.get("outcome") == "unknown":
                return completed_response
        return JSONResponse({
            "ok": True,
            "cancelled": True,
            "outcome": "cancelled",
            "status": "cancelled",
            "event_id": event_id,
        })

    register_connector_webhook(
        router,
        registry_provider=registry_provider,
        turn_service_provider=turn_service_provider,
        active_workspace_id_provider=active_workspace_id_provider,
        delivery_store_provider=delivery_store_provider,
        fast_ack=fast_ack,
        active_tasks=active_tasks,
        active_phases=active_phases,
        active_event_ids=active_event_ids,
        qq_recent_events=qq_recent_events,
        qq_inflight=qq_inflight,
        admit_qq=_admit_qq,
    )

    recovery_controller = ConnectorRecoveryController(
        store_provider=delivery_store_provider,
        active_tasks=active_tasks,
        retry_callback=retry_connector_delivery,
        interval_seconds=recovery_interval_seconds,
        metrics_path=recovery_metrics_path,
    ) if recovery_interval_seconds is not None and recovery_interval_seconds > 0 else None
    # APIRouter has no typed extension slot; lifespan discovers this controller dynamically.
    setattr(router, "connector_recovery_controller", recovery_controller)
