"""Memory references stored on chat messages."""

from __future__ import annotations

import json

from .models import ChatMessage
from .repository_errors import DatabaseError


class MemoryReferenceRepositoryMixin:
    """Memory references stored on chat messages."""

    def clear_memory_references(self, memory_ids: list[str]) -> int:
        target_ids = {str(memory_id).strip() for memory_id in memory_ids if str(memory_id).strip()}
        if not target_ids:
            return 0

        session = self.SessionLocal()
        try:
            changed = 0
            messages = session.query(ChatMessage).filter(ChatMessage.memory_trace.isnot(None)).all()
            for message in messages:
                try:
                    trace = json.loads(message.memory_trace or "[]")
                except (TypeError, ValueError):
                    continue
                if not isinstance(trace, list):
                    continue
                filtered = [
                    source for source in trace
                    if not isinstance(source, dict) or str(source.get("id") or "").strip() not in target_ids
                ]
                if len(filtered) == len(trace):
                    continue
                message.memory_trace = json.dumps(filtered, ensure_ascii=False) if filtered else None
                changed += 1
            session.commit()
            return changed
        except Exception as exc:
            session.rollback()
            raise DatabaseError(f"failed_to_clear_memory_references: {exc}") from exc
        finally:
            session.close()

    def count_memory_references(self, memory_ids: list[str]) -> int:
        """Count messages whose memory trace references any target id."""
        target_ids = {str(memory_id).strip() for memory_id in memory_ids if str(memory_id).strip()}
        if not target_ids:
            return 0

        session = self.SessionLocal()
        try:
            affected = 0
            messages = session.query(ChatMessage).filter(ChatMessage.memory_trace.isnot(None)).all()
            for message in messages:
                try:
                    trace = json.loads(message.memory_trace or "[]")
                except (TypeError, ValueError):
                    continue
                if not isinstance(trace, list):
                    continue
                if any(
                    isinstance(source, dict) and str(source.get("id") or "").strip() in target_ids
                    for source in trace
                ):
                    affected += 1
            return affected
        except Exception as exc:
            raise DatabaseError(f"failed_to_count_memory_references: {exc}") from exc
        finally:
            session.close()
