"""Chat session lifecycle and branching."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from .models import ChatMessage, ChatSession
from .repository_common import _isoformat_or_none, logger
from .repository_errors import DatabaseError, NotFoundError

_PERSONA_OVERRIDES_UNSET: Any = object()


def validate_persona_overrides(value: Any) -> dict[str, str] | None:
    """Validate the complete session override; empty strings explicitly clear fields."""
    if value is None:
        return None
    if not isinstance(value, dict):
        raise TypeError("persona_overrides_must_be_object_or_null")
    if value.keys() - {"scenario", "exampleDialogue"}:
        raise ValueError("persona_overrides_unknown_fields")
    for field, text in value.items():
        if not isinstance(text, str):
            raise TypeError(f"persona_overrides_{field}_must_be_string")
        if len(text) > 1600:
            raise ValueError(f"persona_overrides_{field}_too_long")
    return dict(value)


class SessionRepositoryMixin:
    """Chat session lifecycle and branching."""

    def _session_to_record(self, chat_session: ChatSession) -> dict[str, Any]:
        return {
            "id": chat_session.id,
            "workspace_id": chat_session.workspace_id,
            "title": chat_session.title,
            "summary": chat_session.summary,
            "persona_overrides": chat_session.persona_overrides,
            "pinned": bool(chat_session.pinned),
            "archived": bool(chat_session.archived),
            "parent_session_id": chat_session.parent_session_id,
            "branched_from_message_id": chat_session.branched_from_message_id,
            "created_at": _isoformat_or_none(chat_session.created_at),
            "updated_at": _isoformat_or_none(chat_session.updated_at),
            "message_count": int(chat_session.message_count or 0),
            "total_tokens": int(chat_session.total_tokens or 0),
        }

    def get_all_sessions(self, workspace_id: str | None = None) -> list[dict[str, Any]]:
        """获取所有会话

        Returns:
            会话列表

        Raises:
            DatabaseError: 查询失败时抛出
        """
        session = self.SessionLocal()
        try:
            query = session.query(ChatSession)
            if workspace_id is not None:
                query = query.filter_by(workspace_id=self._normalize_workspace_id(workspace_id))
            sessions = query.order_by(ChatSession.updated_at.desc()).all()

            return [self._session_to_record(chat_session) for chat_session in sessions]
        except Exception as exc:
            logger.exception(f"Failed to get sessions: {exc}")
            raise DatabaseError(f"failed_to_get_sessions: {exc}") from exc
        finally:
            session.close()

    def get_session_workspace_id(self, session_id: str) -> str:
        """Return the workspace that owns a chat session."""
        session = self.SessionLocal()
        try:
            chat_session = session.query(ChatSession).filter_by(id=session_id).first()
            if not chat_session:
                raise NotFoundError(f"session_not_found: {session_id}")
            return self._normalize_workspace_id(chat_session.workspace_id)
        except NotFoundError:
            raise
        except Exception as exc:
            logger.exception(f"Failed to get session workspace: {exc}")
            raise DatabaseError(f"failed_to_get_session_workspace: {exc}") from exc
        finally:
            session.close()

    def delete_session(self, session_id: str, workspace_id: str | None = None) -> None:
        """删除会话及其所有消息

        Args:
            session_id: 会话 ID

        Raises:
            DatabaseError: 删除失败时抛出
        """
        session = self.SessionLocal()
        try:
            session_query = session.query(ChatSession).filter_by(id=session_id)
            if workspace_id is not None:
                session_query = session_query.filter_by(workspace_id=self._normalize_workspace_id(workspace_id))
            chat_session = session_query.first()
            if not chat_session:
                raise NotFoundError(f"session_not_found: {session_id}")
            session.query(ChatMessage).filter_by(session_id=session_id).delete()
            session.delete(chat_session)

            session.commit()
            logger.info(f"Session deleted: {session_id}")
        except NotFoundError:
            session.rollback()
            raise
        except Exception as exc:
            logger.exception(f"Failed to delete session: {exc}")
            session.rollback()
            raise DatabaseError(f"failed_to_delete_session: {exc}") from exc
        finally:
            session.close()

    def list_workspace_sessions(self, workspace_id: str) -> list[dict[str, Any]]:
        session = self.SessionLocal()
        try:
            normalized_workspace_id = self._require_workspace(session, workspace_id)
            query = session.query(ChatSession).filter_by(workspace_id=normalized_workspace_id)
            sessions = query.order_by(ChatSession.pinned.desc(), ChatSession.updated_at.desc()).all()
            return [self._session_to_record(chat_session) for chat_session in sessions]
        finally:
            session.close()

    def get_chat_session(self, session_id: str, *, workspace_id: str) -> dict[str, Any] | None:
        """Read one session, rejecting use from a different workspace."""
        with self.SessionLocal() as session:
            chat_session = session.query(ChatSession).filter_by(id=session_id).first()
            if chat_session is None:
                return None
            if chat_session.workspace_id != self._normalize_workspace_id(workspace_id):
                raise DatabaseError("session_workspace_mismatch")
            return self._session_to_record(chat_session)

    def create_chat_session(
        self, workspace_id: str, title: str | None = None, *, persona_overrides: Any = None,
    ) -> dict[str, Any]:
        persona_overrides = validate_persona_overrides(persona_overrides)
        session = self.SessionLocal()
        try:
            normalized_workspace_id = self._require_workspace(session, workspace_id)
            session_id = f"sess_{uuid4().hex[:20]}"
            chat_session = ChatSession(
                id=session_id,
                workspace_id=normalized_workspace_id,
                persona_overrides=persona_overrides,
                title=title or f"Chat {datetime.now(UTC).strftime('%Y-%m-%d %H:%M:%S')}",
                pinned=False,
            )
            session.add(chat_session)
            session.commit()
            return self._session_to_record(chat_session)
        except NotFoundError:
            session.rollback()
            raise
        except Exception as exc:
            session.rollback()
            raise DatabaseError(f"failed_to_create_chat_session: {exc}") from exc
        finally:
            session.close()

    def update_chat_session(self, session_id: str, *, summary: str | None = None, pinned: bool | None = None, title: str | None = None, archived: bool | None = None, workspace_id: str | None = None, persona_overrides: Any = _PERSONA_OVERRIDES_UNSET) -> dict[str, Any]:
        if persona_overrides is not _PERSONA_OVERRIDES_UNSET:
            persona_overrides = validate_persona_overrides(persona_overrides)
        session = self.SessionLocal()
        try:
            query = session.query(ChatSession).filter_by(id=session_id)
            if workspace_id is not None:
                query = query.filter_by(workspace_id=self._normalize_workspace_id(workspace_id))
            chat_session = query.first()
            if not chat_session:
                raise NotFoundError(f"session_not_found: {session_id}")
            if persona_overrides is not _PERSONA_OVERRIDES_UNSET:
                chat_session.persona_overrides = persona_overrides
            if summary is not None:
                chat_session.summary = summary
            if pinned is not None:
                chat_session.pinned = pinned
            if title is not None:
                chat_session.title = title
            if archived is not None:
                chat_session.archived = archived
            chat_session.updated_at = datetime.now(UTC)
            session.commit()
            return self._session_to_record(chat_session)
        finally:
            session.close()

    def branch_chat_session(
        self,
        source_session_id: str,
        message_id: int,
        *,
        title: str | None = None,
        workspace_id: str | None = None,
    ) -> dict[str, Any]:
        session = self.SessionLocal()
        try:
            source = session.query(ChatSession).filter_by(id=source_session_id).first()
            if not source:
                raise NotFoundError(f"session_not_found: {source_session_id}")
            source_workspace_id = self._normalize_workspace_id(source.workspace_id)
            requested_workspace_id = self._normalize_workspace_id(workspace_id or source_workspace_id)
            if requested_workspace_id != source_workspace_id:
                raise DatabaseError("session_workspace_mismatch")

            branch_point = session.query(ChatMessage).filter_by(id=message_id, session_id=source_session_id).first()
            if not branch_point:
                raise NotFoundError(f"message_not_found_in_session: {message_id}")
            source_messages = session.query(ChatMessage)\
                .filter(ChatMessage.session_id == source_session_id, ChatMessage.id <= message_id)\
                .order_by(ChatMessage.id.asc())\
                .all()

            branch_session = ChatSession(
                id=f"sess_{uuid4().hex[:20]}",
                workspace_id=source_workspace_id,
                title=title or f"{source.title or 'Chat'} branch",
                pinned=False,
                archived=False,
                persona_overrides=dict(source.persona_overrides) if source.persona_overrides is not None else None,
                parent_session_id=source_session_id,
                branched_from_message_id=message_id,
                message_count=len(source_messages),
                total_tokens=sum(int(message.tokens_used or 0) for message in source_messages),
            )
            session.add(branch_session)
            session.flush()
            for message in source_messages:
                session.add(ChatMessage(
                    session_id=branch_session.id,
                    role=message.role,
                    content=message.content,
                    timestamp=message.timestamp,
                    tokens_used=message.tokens_used,
                    model=message.model,
                    tool_trace=message.tool_trace,
                    memory_trace=message.memory_trace,
                ))
            session.commit()
            session.refresh(branch_session)
            return self._session_to_record(branch_session)
        except (NotFoundError, DatabaseError):
            session.rollback()
            raise
        except Exception as exc:
            session.rollback()
            raise DatabaseError(f"failed_to_branch_chat_session: {exc}") from exc
        finally:
            session.close()
