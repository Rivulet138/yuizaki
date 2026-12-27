"""Schedule management and execution endpoints."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Coroutine
from typing import Any

activity_logger = logging.getLogger("yuizaki.activity")


def build_schedules_state_endpoint(schedule_store: Any) -> Callable[[], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint() -> dict[str, Any]:
        return await asyncio.to_thread(
            lambda: {
                "tasks": [task.__dict__ for task in schedule_store.list()],
            }
        )

    return _endpoint


def build_create_once_schedule_endpoint(scheduler: Any) -> Callable[[str, str, int], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(name: str, prompt: str, run_after_seconds: int) -> dict[str, Any]:
        task = await scheduler.add_once(name, prompt, run_after_seconds)
        activity_logger.info("Scheduled task %s created (once)", task.id)
        return {"ok": True, "task": task.__dict__}

    return _endpoint


def build_create_interval_schedule_endpoint(scheduler: Any) -> Callable[[str, str, int], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(name: str, prompt: str, interval_seconds: int) -> dict[str, Any]:
        task = await scheduler.add_interval(name, prompt, interval_seconds)
        activity_logger.info("Scheduled task %s created (interval)", task.id)
        return {"ok": True, "task": task.__dict__}

    return _endpoint


def build_remove_schedule_endpoint(scheduler: Any) -> Callable[[str], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(task_id: str) -> dict[str, Any]:
        await scheduler.remove_task(task_id)
        activity_logger.info("Scheduled task %s removal requested", task_id)
        return {"ok": True}

    return _endpoint


def build_toggle_schedule_endpoint(scheduler: Any) -> Callable[[str, bool], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(task_id: str, enabled: bool) -> dict[str, Any]:
        task = await scheduler.set_enabled(task_id, enabled)
        if task is not None:
            activity_logger.info("Scheduled task %s %s", task_id, "enabled" if enabled else "disabled")
        return {"ok": task is not None, "task": task.__dict__ if task else None}

    return _endpoint


def build_run_schedule_now_endpoint(scheduler: Any) -> Callable[[str], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(task_id: str) -> dict[str, Any]:
        task = await scheduler.run_now(task_id)
        if task is not None:
            activity_logger.info("Scheduled task %s requested to run", task_id)
        get_run = getattr(scheduler, "get_run", None)
        run = get_run(task_id) if task is not None and callable(get_run) else None
        return {"ok": task is not None, "task": task.__dict__ if task else None, "run": run}

    return _endpoint


def build_cancel_schedule_endpoint(scheduler: Any) -> Callable[[str], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(task_or_job_id: str) -> dict[str, Any]:
        cancelled = await scheduler.cancel(task_or_job_id)
        if cancelled:
            activity_logger.info("Scheduled task or run %s cancelled", task_or_job_id)
        get_run = getattr(scheduler, "get_run", None)
        run = get_run(task_or_job_id) if callable(get_run) else None
        return {"ok": cancelled, "run": run}

    return _endpoint
