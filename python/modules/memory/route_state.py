"""State containers for memory index rebuilds and API runtime."""
from __future__ import annotations

import asyncio
import threading
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from .backend import MemoryBackend
from .operations import MemoryOperationLog
from .pipeline import RetrievalPipeline


@dataclass
class MemoryIndexRebuildJob:
  job_id: str
  state: str
  phase: str
  total_count: int
  processed_count: int = 0
  started_at: str = field(default_factory=lambda: datetime.now(UTC).isoformat())
  updated_at: str = field(default_factory=lambda: datetime.now(UTC).isoformat())
  finished_at: str | None = None
  last_error: str | None = None
  recoverable: bool = False
  retry_of: str | None = None
  result: dict[str, Any] | None = None
  index_generation: str | None = None
  snapshot_revision: int | None = None
  cursor_key: str | None = None
  embedding_config_revision: str | None = None

  @classmethod
  def from_snapshot(cls, snapshot: Mapping[str, Any]) -> MemoryIndexRebuildJob:
    return cls(
      job_id=str(snapshot.get("job_id") or ""),
      state=str(snapshot.get("state") or "unknown"),
      phase=str(snapshot.get("phase") or "unknown"),
      total_count=max(0, int(snapshot.get("total_count") or 0)),
      processed_count=max(0, int(snapshot.get("processed_count") or 0)),
      started_at=str(snapshot.get("started_at") or datetime.now(UTC).isoformat()),
      updated_at=str(snapshot.get("updated_at") or datetime.now(UTC).isoformat()),
      finished_at=str(snapshot["finished_at"]) if snapshot.get("finished_at") else None,
      last_error=str(snapshot["last_error"]) if snapshot.get("last_error") else None,
      recoverable=bool(snapshot.get("recoverable")),
      retry_of=str(snapshot["retry_of"]) if snapshot.get("retry_of") else None,
      result=dict(snapshot["result"]) if isinstance(snapshot.get("result"), Mapping) else None,
      index_generation=(
        str(snapshot["index_generation"])
        if snapshot.get("index_generation")
        else None
      ),
      snapshot_revision=(
        int(snapshot["snapshot_revision"])
        if snapshot.get("snapshot_revision") is not None
        else None
      ),
      cursor_key=str(snapshot["cursor_key"]) if snapshot.get("cursor_key") else None,
      embedding_config_revision=(
        str(snapshot["embedding_config_revision"])
        if snapshot.get("embedding_config_revision")
        else None
      ),
    )

  def snapshot(self) -> dict[str, Any]:
    return {
      "job_id": self.job_id,
      "state": self.state,
      "phase": self.phase,
      "processed_count": self.processed_count,
      "total_count": self.total_count,
      "started_at": self.started_at,
      "updated_at": self.updated_at,
      "finished_at": self.finished_at,
      "last_error": self.last_error,
      "recoverable": self.recoverable,
      "retry_of": self.retry_of,
      "result": self.result,
      "index_generation": self.index_generation,
      "snapshot_revision": self.snapshot_revision,
      "cursor_key": self.cursor_key,
      "embedding_config_revision": self.embedding_config_revision,
    }


@dataclass
class MemoryState:
  """In-memory state for documents and vector index."""

  store: MemoryBackend
  pipeline: RetrievalPipeline | None = None
  status: str = "idle"   # idle | indexing | error
  io_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
  mutation_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
  rebuild_job: MemoryIndexRebuildJob | None = None
  rebuild_task: asyncio.Task[Any] | None = field(default=None, repr=False)
  rebuild_cancel_event: threading.Event | None = field(default=None, repr=False)
  rebuild_launch_lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)
  operation_log: MemoryOperationLog = field(default_factory=MemoryOperationLog, repr=False)
