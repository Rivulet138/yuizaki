from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from .stream_runtime_persistence import (
    _MAX_EVENT_AUTHOR,
    _MAX_EVENT_TEXT,
)


class StreamEventQueueMixin:
    """Event queue and draft lifecycle operations owned by StreamRuntime."""

    def get_event(self, event_id: str) -> dict[str, Any] | None:
        """Return one queued event without changing delivery state."""
        normalized = str(event_id or "").strip()
        if not normalized:
            return None
        with self._lock:
            for event in reversed(self._events):
                if event.get("eventId") == normalized:
                    return deepcopy(event)
        return None

    def claim_next_draft_event(self) -> dict[str, Any] | None:
        """Atomically claim the oldest pending event for local draft generation."""
        with self._lock:
            for event in self._events:
                if event.get("draftState", "pending") != "pending":
                    continue
                event["draftState"] = "processing"
                event.pop("draftError", None)
                self._persist_events_locked()
                return deepcopy(event)
        return None

    def release_draft_event(self, event_id: str) -> dict[str, Any] | None:
        """Return an interrupted draft claim to ``pending`` for safe retry.

        Cancellation is different from a provider failure: no draft outcome was
        observed, so the event must remain eligible after an in-process stop.
        Only the owner state ``processing`` is released; completed or failed
        records are never reopened implicitly.
        """
        normalized = str(event_id or "").strip()
        if not normalized:
            return None
        with self._lock:
            for event in self._events:
                if event.get("eventId") != normalized:
                    continue
                if event.get("draftState", "pending") != "processing":
                    return deepcopy(event)
                event["draftState"] = "pending"
                event.pop("draftError", None)
                self._persist_events_locked()
                return deepcopy(event)
        return None

    def complete_draft_event(self, event_id: str, status: str, error: str | None = None) -> dict[str, Any] | None:
        normalized = str(event_id or "").strip()
        state = str(status or "").strip().lower()
        if state not in {"generated", "failed"}:
            raise ValueError("draft status must be generated or failed")
        with self._lock:
            for event in self._events:
                if event.get("eventId") == normalized:
                    event["draftState"] = state
                    if error:
                        event["draftError"] = str(error)[:400]
                    else:
                        event.pop("draftError", None)
                    self._persist_events_locked()
                    return deepcopy(event)
        return None


    def enqueue_event(self, payload: Mapping[str, Any] | None = None) -> dict[str, Any]:
        body = dict(payload or {})
        kind = body.get("kind")
        text = body.get("text")
        author = body.get("author", "")
        source = body.get("source", "local")
        if kind not in {"chat", "caption"}:
            raise ValueError("kind must be chat or caption")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("text must not be empty")
        if len(text) > _MAX_EVENT_TEXT:
            raise ValueError(f"text must be {_MAX_EVENT_TEXT} characters or less")
        if not isinstance(author, str):
            raise TypeError("author must be a string")
        if len(author) > _MAX_EVENT_AUTHOR:
            raise ValueError(f"author must be {_MAX_EVENT_AUTHOR} characters or less")
        if not isinstance(source, str):
            raise TypeError("source must be a string")
        if len(source) > 80:
            raise ValueError("source must be 80 characters or less")
        event = {
            "eventId": f"stream-event-{uuid4().hex}",
            "kind": kind,
            "text": text.strip(),
            "author": author.strip() or None,
            "receivedAt": datetime.now(UTC).isoformat(),
            "source": source.strip() or "local",
            "delivered": False,
            "draftState": "pending",
            "externalSideEffects": False,
        }
        with self._lock:
            self._events.append(event)
            self._persist_events_locked()
            self._state["lastAction"] = {
                "action": "stream.event_enqueue",
                "eventId": event["eventId"],
                "at": event["receivedAt"],
                "externalSideEffects": False,
            }
        return {"schemaVersion": self.SCHEMA_VERSION, "ok": True, "event": deepcopy(event), "queued": True}
