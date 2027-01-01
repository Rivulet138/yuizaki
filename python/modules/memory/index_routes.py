"""Memory vector-index rebuild lifecycle and routes."""
from __future__ import annotations

import asyncio
import inspect
import threading
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException
from starlette.concurrency import run_in_threadpool

from .route_state import MemoryIndexRebuildJob, MemoryState
from .vector_store import is_memory_recallable


def register_memory_index_routes(
    router: APIRouter,
    state: MemoryState,
    run_store_call: Callable[..., Any],
    persist_rebuild_job: Callable[[MemoryIndexRebuildJob], None],
) -> None:
    def _touch_rebuild_job(job: MemoryIndexRebuildJob) -> None:
      job.updated_at = datetime.now(UTC).isoformat()
      persist_rebuild_job(job)

    def _rebuild_progress(processed: int, total: int, phase: str) -> None:
      job = state.rebuild_job
      if job is None:
        return
      normalized_phase = str(phase or "indexing")
      if normalized_phase in {"indexing", "complete"}:
        job.processed_count = max(job.processed_count, int(processed), 0)
        job.total_count = max(job.total_count, job.processed_count, int(total))
      job.phase = normalized_phase
      _touch_rebuild_job(job)

    def _rebuild_checkpoint(cursor_key: str, processed: int, total: int, phase: str) -> None:
      job = state.rebuild_job
      if job is None:
        return
      job.cursor_key = str(cursor_key) or None
      job.processed_count = max(job.processed_count, int(processed), 0)
      job.total_count = max(job.total_count, job.processed_count, int(total))
      job.phase = str(phase or "indexing")
      _touch_rebuild_job(job)

    def _invoke_index_rebuild(
      job: MemoryIndexRebuildJob,
      cancel_event: threading.Event,
    ) -> dict[str, Any]:
      rebuild = state.store.rebuild_index
      parameters = inspect.signature(rebuild).parameters
      kwargs: dict[str, Any] = {}
      if "progress_callback" in parameters:
        kwargs["progress_callback"] = _rebuild_progress
      if "should_cancel" in parameters:
        kwargs["should_cancel"] = cancel_event.is_set
      if "checkpoint_callback" in parameters:
        kwargs["checkpoint_callback"] = _rebuild_checkpoint
      for name, value in (
        ("snapshot_revision", job.snapshot_revision),
        ("index_generation", job.index_generation),
        ("cursor_key", job.cursor_key),
        ("embedding_config_revision", job.embedding_config_revision),
        ("processed_count", job.processed_count),
      ):
        if name in parameters and value is not None:
          kwargs[name] = value
      return rebuild(**kwargs)

    async def _run_index_rebuild_job(job: MemoryIndexRebuildJob, cancel_event: threading.Event) -> None:
      job.state = "running"
      job.phase = "indexing"
      _touch_rebuild_job(job)
      try:
        result = await run_in_threadpool(lambda: _invoke_index_rebuild(job, cancel_event))
        if cancel_event.is_set() or str(result.get("status", "")).lower() == "cancelled":
          job.state = "cancelled"
          job.phase = "cancelled"
          job.recoverable = True
          state.status = "idle"
        else:
          job.result = dict(result)
          job.processed_count = int(result.get("indexed_count", job.processed_count))
          job.total_count = int(result.get("document_count", job.total_count))
          job.state = "completed"
          job.phase = "completed"
          job.recoverable = False
          state.status = "idle"
      except asyncio.CancelledError:
        cancel_event.set()
        job.state = "interrupted"
        job.phase = "interrupted"
        job.last_error = "memory service stopped while rebuilding the index"
        job.recoverable = True
        state.status = "error"
        raise
      except Exception as exc:  # noqa: BLE001
        cancelled = cancel_event.is_set() or exc.__class__.__name__ == "MemoryIndexRebuildCancelled"
        job.state = "cancelled" if cancelled else "failed"
        job.phase = job.state
        job.last_error = None if cancelled else str(exc)
        job.recoverable = True
        state.status = "idle" if cancelled else "error"
      finally:
        job.finished_at = datetime.now(UTC).isoformat()
        _touch_rebuild_job(job)

    async def _start_index_rebuild(*, retry_of: str | None = None) -> dict[str, Any]:
      async with state.rebuild_launch_lock:
        if state.rebuild_task is not None and not state.rebuild_task.done():
          current = state.rebuild_job
          return {
            "status": "indexing",
            "index_status": state.status,
            "job": current.snapshot() if current else None,
          }

        documents = await run_store_call(state.store.list_documents)
        checkpoint_context: Mapping[str, Any] | None = None
        get_checkpoint_context = getattr(state.store, "get_rebuild_checkpoint_context", None)
        if callable(get_checkpoint_context):
          resolved_context = await run_store_call(get_checkpoint_context)
          if isinstance(resolved_context, Mapping):
            checkpoint_context = resolved_context

        previous_job = state.rebuild_job if retry_of else None
        snapshot_revision: int | None = None
        embedding_config_revision: str | None = None
        index_generation: str | None = None
        cursor_key: str | None = None
        processed_count = 0
        if checkpoint_context is not None:
          snapshot_revision = int(checkpoint_context["snapshot_revision"])
          embedding_config_revision = str(checkpoint_context["embedding_config_revision"])
          resumable_job = previous_job if (
            previous_job is not None
            and checkpoint_context.get("durable_resume")
            and previous_job.index_generation
            and previous_job.snapshot_revision == snapshot_revision
            and previous_job.embedding_config_revision == embedding_config_revision
          ) else None
          if resumable_job is not None:
            index_generation = resumable_job.index_generation
            cursor_key = resumable_job.cursor_key
            processed_count = resumable_job.processed_count
          else:
            index_generation = uuid4().hex

        job = MemoryIndexRebuildJob(
          job_id=uuid4().hex,
          state="queued",
          phase="queued",
          total_count=len(documents),
          processed_count=processed_count,
          retry_of=retry_of,
          index_generation=index_generation,
          snapshot_revision=snapshot_revision,
          cursor_key=cursor_key,
          embedding_config_revision=embedding_config_revision,
        )
        cancel_event = threading.Event()
        state.rebuild_job = job
        state.rebuild_cancel_event = cancel_event
        state.status = "indexing"
        mark_dirty = getattr(state.store, "mark_index_dirty", None)
        if callable(mark_dirty):
          mark_dirty()
        persist_rebuild_job(job)
        state.rebuild_task = asyncio.create_task(_run_index_rebuild_job(job, cancel_event))
        return {
          "status": "indexing",
          "index_status": state.status,
          "job": job.snapshot(),
        }

    @router.get("/index/status")
    async def index_status() -> dict[str, Any]:
      backend_status = await run_store_call(state.store.get_status)
      documents = await run_store_call(state.store.list_documents)
      recallable_count = sum(1 for document in documents if is_memory_recallable(document))
      metadata = dict(backend_status.metadata or {})
      metadata.update({
        "document_count": len(documents),
        "recallable_count": recallable_count,
        "rebuild_job": state.rebuild_job.snapshot() if state.rebuild_job else None,
      })
      return {
        "status": state.status,
        "count": len(documents),
        "backend": backend_status.backend,
        "healthy": backend_status.healthy,
        "message": backend_status.message,
        "metadata": metadata,
        "job": state.rebuild_job.snapshot() if state.rebuild_job else None,
      }

    @router.post("/index/rebuild")
    async def rebuild_index() -> dict[str, Any]:
      return await _start_index_rebuild()

    @router.get("/index/rebuild/{job_id}")
    async def rebuild_index_job(job_id: str) -> dict[str, Any]:
      job = state.rebuild_job
      if job is None or job.job_id != job_id:
        raise HTTPException(status_code=404, detail="memory index rebuild job not found")
      return {"status": job.state, "index_status": state.status, "job": job.snapshot()}

    @router.post("/index/rebuild/{job_id}/cancel")
    async def cancel_rebuild_index_job(job_id: str) -> dict[str, Any]:
      job = state.rebuild_job
      if job is None or job.job_id != job_id:
        raise HTTPException(status_code=404, detail="memory index rebuild job not found")
      if job.state not in {"queued", "running", "cancelling"}:
        return {"status": job.state, "index_status": state.status, "job": job.snapshot()}
      if state.rebuild_cancel_event is not None:
        state.rebuild_cancel_event.set()
      job.state = "cancelling"
      job.phase = "cancelling"
      job.recoverable = True
      _touch_rebuild_job(job)
      return {"status": "cancelling", "index_status": state.status, "job": job.snapshot()}

    @router.post("/index/rebuild/{job_id}/retry")
    async def retry_rebuild_index_job(job_id: str) -> dict[str, Any]:
      job = state.rebuild_job
      if job is None or job.job_id != job_id:
        raise HTTPException(status_code=404, detail="memory index rebuild job not found")
      if job.state not in {"cancelled", "failed", "interrupted"}:
        raise HTTPException(status_code=409, detail="memory index rebuild job is not recoverable")
      return await _start_index_rebuild(retry_of=job_id)

