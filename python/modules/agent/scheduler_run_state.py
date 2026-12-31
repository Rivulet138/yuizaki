from __future__ import annotations

import asyncio
import inspect
import logging
import time
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from .context import AgentRequestContext

if TYPE_CHECKING:
    from .schedule_store import ScheduledTask
    from .scheduler import _ScheduledRun

_TERMINAL_RUN_STATUSES = frozenset({
    "completed",
    "failed",
    "cancelled",
    "interrupted",
    "unknown_effect",
})

logger = logging.getLogger("yuizaki.scheduler.run_state")


class SchedulerRunStateMixin:
    """Durable run reconciliation, event projection, and run queries."""

    async def _load_durable_commit(
        self,
        ctx: AgentRequestContext | None,
    ) -> Mapping[str, Any] | None:
        if not isinstance(ctx, AgentRequestContext) or self.turn_service is None:
            return None
        ports = getattr(self.turn_service, "ports", None)
        loader = getattr(ports, "load", None)
        idempotency_key = getattr(self.turn_service, "idempotency_key", None)
        semantic_fingerprint = getattr(self.turn_service, "semantic_fingerprint", None)
        if not callable(loader) or not callable(idempotency_key) or not callable(semantic_fingerprint):
            return None
        expected_key = str(idempotency_key(ctx))
        expected_fingerprint = str(semantic_fingerprint(ctx))
        stored = loader(expected_key)
        if inspect.isawaitable(stored):
            stored = await stored
        if not isinstance(stored, Mapping):
            return None
        if str(stored.get("idempotency_key") or "") != expected_key:
            return None
        if str(stored.get("semantic_fingerprint") or "") != expected_fingerprint:
            return None
        if not isinstance(stored.get("result"), Mapping):
            return None
        return stored

    @staticmethod
    def _apply_authoritative_result(
        run: _ScheduledRun,
        task: ScheduledTask,
        result: Any,
        *,
        finished_at: float | None = None,
    ) -> None:
        def field_value(name: str, default: Any) -> Any:
            return result.get(name, default) if isinstance(result, Mapping) else getattr(result, name, default)

        outcome = str(field_value("outcome", "completed") or "completed").strip().lower()
        if outcome not in _TERMINAL_RUN_STATUSES:
            raise ValueError(f"unsupported authoritative scheduler outcome: {outcome}")
        summary = str(field_value("reply", "") or "")[:160] or None
        run.status = outcome
        run.outcome = outcome
        # An unknown external effect is terminal and must never advertise an
        # automatic retry, including when replaying malformed durable data.
        run.retryable = False if outcome == "unknown_effect" else bool(field_value("retryable", False))
        run.summary = summary
        run.configured_budget = dict(field_value("configured_budget", {}) or {})
        run.consumed_usage = dict(field_value("consumed_usage", {}) or {})
        run.finished_at = float(finished_at) if finished_at is not None else time.time()
        task.last_status = "ok" if outcome == "completed" else outcome
        task.last_request_id = run.request_id
        task.last_run_summary = summary

    def _reconcile_durable_commit(
        self,
        run: _ScheduledRun,
        task: ScheduledTask,
        stored: Mapping[str, Any] | None,
    ) -> bool:
        if stored is None:
            return False
        result = stored.get("result")
        if not isinstance(result, Mapping):
            return False
        created_at = stored.get("created_at")
        self._apply_authoritative_result(
            run,
            task,
            result,
            finished_at=float(created_at) if created_at is not None else None,
        )
        return True

    def _emit_event(self, run: _ScheduledRun, task: ScheduledTask, status: str, **data: Any) -> None:
        run.status = status
        if status in _TERMINAL_RUN_STATUSES:
            run.finished_at = time.time()
        self._job_events.append(
            workspace_id=run.workspace_id,
            session_id=run.session_id,
            turn_id=run.turn_id,
            job_id=run.job_id,
            run_id=run.run_id,
            request_id=run.request_id,
            interruption_epoch=run.interruption_epoch,
            source="scheduler",
            timestamp=time.time(),
            status=status,
            data={"taskId": task.id, "runId": run.run_id, "taskName": task.name, "mode": task.mode, **data},
        )

    def _interruption_epoch(self) -> int:
        if self.interruption_epoch_provider is None:
            return 0
        try:
            return max(0, int(self.interruption_epoch_provider()))
        except Exception:
            logger.exception("Failed to resolve scheduler interruption epoch")
            return 0

    def _trim_run_history(self, max_runs: int = 256) -> None:
        while len(self._runs_by_id) > max_runs:
            removable_id = next(
                (
                    run_id
                    for run_id, run in self._runs_by_id.items()
                    if run.status in _TERMINAL_RUN_STATUSES
                ),
                None,
            )
            if removable_id is None:
                return
            removed = self._runs_by_id.pop(removable_id)
            self._runs_by_job.pop(removed.job_id, None)
            if self._latest_runs_by_task.get(removed.task_id) is removed:
                self._latest_runs_by_task.pop(removed.task_id, None)

    @staticmethod
    def _serialize_run(run: _ScheduledRun) -> dict[str, Any]:
        return {
            "taskId": run.task_id,
            "runId": run.run_id,
            "jobId": run.job_id,
            "requestId": run.request_id,
            "workspaceId": run.workspace_id,
            "sessionId": run.session_id,
            "turnId": run.turn_id,
            "status": run.status,
            "outcome": run.outcome,
            "retryable": run.retryable,
            "summary": run.summary,
            "configuredBudget": dict(run.configured_budget),
            "consumedUsage": dict(run.consumed_usage),
            "createdAt": run.created_at,
            "finishedAt": run.finished_at,
        }

    def _resolve_run(self, task_job_or_run_id: str) -> _ScheduledRun | None:
        return (
            self._runs_by_task.get(task_job_or_run_id)
            or self._runs_by_job.get(task_job_or_run_id)
            or self._runs_by_id.get(task_job_or_run_id)
            or self._latest_runs_by_task.get(task_job_or_run_id)
        )

    def get_run(self, task_job_or_run_id: str) -> dict[str, Any] | None:
        run = self._resolve_run(task_job_or_run_id)
        return self._serialize_run(run) if run is not None else None

    def snapshot_job_events(self) -> list[dict[str, Any]]:
        return self._job_events.snapshot()

    def active_job_ids(self) -> list[str]:
        return self._job_events.active_job_ids()

    async def wait_for_task(self, task_job_or_run_id: str, timeout: float | None = None) -> None:
        run = self._resolve_run(task_job_or_run_id)
        if run is None or run.background_task is None:
            return
        waiter = asyncio.shield(run.background_task)
        if timeout is None:
            await waiter
        else:
            await asyncio.wait_for(waiter, timeout=timeout)
