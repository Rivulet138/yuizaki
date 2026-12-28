"""Background recovery and telemetry for expired connector turn leases."""

from __future__ import annotations

import asyncio
import json
import logging
import math
import time
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path
from threading import Lock
from typing import Any

from fastapi.responses import JSONResponse

LOGGER = logging.getLogger("routes.connector_api")


class ConnectorRecoveryController:
    """Discover only expired inbound leases and replay them through retry."""

    def __init__(
        self,
        *,
        store_provider: Callable[[], Any] | None,
        active_tasks: Mapping[str, asyncio.Task[JSONResponse]],
        retry_callback: Callable[[str, str], Awaitable[JSONResponse]],
        interval_seconds: float,
        metrics_path: str | Path | None = None,
    ) -> None:
        self._store_provider = store_provider
        self._active_tasks = active_tasks
        self._retry_callback = retry_callback
        self._interval_seconds = max(1.0, float(interval_seconds))
        self._metrics_path = Path(metrics_path) if metrics_path is not None else None
        self._stop = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._metrics_lock = Lock()
        self._metrics: dict[str, Any] = {
            "runs": 0,
            "inspected": 0,
            "recovered": 0,
            "failed": 0,
            "lastRunAt": None,
            "lastError": None,
        }
        self._load_metrics()

    def _load_metrics(self) -> None:
        if self._metrics_path is None:
            return
        try:
            payload = json.loads(self._metrics_path.read_text(encoding="utf-8"))
            if not isinstance(payload, Mapping) or payload.get("schemaVersion") != "yuizaki.connector-recovery.v1":
                return
            for key in ("runs", "inspected", "recovered", "failed"):
                value = payload.get(key)
                if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 10_000_000:
                    self._metrics[key] = value
            last_run = payload.get("lastRunAt")
            if (
                isinstance(last_run, (int, float))
                and not isinstance(last_run, bool)
                and math.isfinite(float(last_run))
                and 0.0 <= float(last_run) <= 10**12
            ):
                self._metrics["lastRunAt"] = float(last_run)
            last_error = payload.get("lastError")
            if last_error is None or isinstance(last_error, str):
                self._metrics["lastError"] = str(last_error)[:160] if last_error else None
        except (OSError, TypeError, ValueError):
            return

    def _persist_metrics(self) -> None:
        if self._metrics_path is None:
            return
        payload = {"schemaVersion": "yuizaki.connector-recovery.v1", **self._metrics}
        try:
            self._metrics_path.parent.mkdir(parents=True, exist_ok=True)
            temporary_path = self._metrics_path.with_suffix(f"{self._metrics_path.suffix}.tmp")
            temporary_path.write_text(json.dumps(payload, ensure_ascii=True), encoding="utf-8")
            temporary_path.replace(self._metrics_path)
        except OSError:
            LOGGER.debug("connector recovery telemetry persistence failed", exc_info=True)

    def snapshot(self) -> dict[str, Any]:
        """Return bounded recovery telemetry without message or credential data."""
        with self._metrics_lock:
            return {
                "schemaVersion": "yuizaki.connector-recovery.v1",
                **self._metrics,
            }

    async def run_once(self) -> dict[str, int]:
        """Recover expired processing rows; leave active and sending rows alone."""

        store = self._store_provider() if self._store_provider is not None else None
        if store is None:
            result = {"inspected": 0, "recovered": 0, "failed": 0}
            with self._metrics_lock:
                self._metrics.update({"runs": self._metrics["runs"] + 1, **result, "lastRunAt": time.time(), "lastError": "delivery_store_unavailable"})
                self._persist_metrics()
            return result
        rows = store.list_connector_deliveries(status="processing", limit=100)
        recovered = 0
        failed = 0
        last_error: str | None = None
        for row in rows:
            connector_id = str(row.get("connector_id") or "").strip().lower()
            event_id = str(row.get("event_id") or "").strip()
            delivery_key = str(row.get("delivery_key") or "").strip()
            if not connector_id or not event_id or not delivery_key:
                continue
            active = self._active_tasks.get(f"{connector_id}:{event_id}")
            if active is not None and not active.done():
                continue
            if not store.recover_stale_connector_turn(delivery_key):
                continue
            recovered += 1
            try:
                response = await self._retry_callback(connector_id, delivery_key)
                status_code = getattr(response, "status_code", None)
                if isinstance(status_code, bool) or not isinstance(status_code, int) or not 200 <= status_code < 300:
                    failed += 1
                    last_error = f"retry_status_{status_code}"[:160]
            except Exception as exc:
                failed += 1
                last_error = f"retry_exception_{type(exc).__name__}"[:160]
                LOGGER.exception(
                    "connector recovery retry failed connector=%s event_id=%s",
                    connector_id,
                    event_id,
                )
        result = {"inspected": len(rows), "recovered": recovered, "failed": failed}
        with self._metrics_lock:
            previously_failed = self._metrics["lastError"] is not None
            self._metrics.update({
                "runs": self._metrics["runs"] + 1,
                "inspected": self._metrics["inspected"] + result["inspected"],
                "recovered": self._metrics["recovered"] + recovered,
                "failed": self._metrics["failed"] + failed,
                "lastRunAt": time.time(),
                "lastError": last_error,
            })
            # Empty healthy scans still advance the live snapshot. Persist work
            # and failure transitions, not a periodic heartbeat to disk.
            if rows or previously_failed:
                self._persist_metrics()
        return result

    async def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._stop.clear()
        self._task = asyncio.create_task(self._run(), name="connector-recovery")

    async def stop(self) -> None:
        task = self._task
        self._task = None
        if task is None:
            return
        self._stop.set()
        await asyncio.gather(task, return_exceptions=True)

    async def _run(self) -> None:
        while not self._stop.is_set():
            try:
                await self.run_once()
            except asyncio.CancelledError:
                raise
            except Exception:
                LOGGER.exception("connector recovery scan failed")
                with self._metrics_lock:
                    self._metrics["lastError"] = "recovery_scan_failed"
                    self._persist_metrics()
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=self._interval_seconds)
            except TimeoutError:
                continue
