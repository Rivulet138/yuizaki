"""Chat message persistence and turn idempotency."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.exc import IntegrityError

from .models import ChatMessage, ChatSession
from .repository_common import _isoformat_or_none, logger
from .repository_errors import DatabaseError, NotFoundError


class MessageRepositoryMixin:
    """Chat message persistence and turn idempotency."""

    def _message_to_record(self, message: ChatMessage) -> dict[str, Any]:
        def decode(value: str | None) -> list[dict[str, Any]]:
            if not value:
                return []
            try:
                payload = json.loads(value)
                return payload if isinstance(payload, list) else []
            except (TypeError, ValueError):
                return []
        tool_trace = decode(message.tool_trace)
        memory_trace = decode(message.memory_trace)
        return {
            "id": message.id,
            "session_id": message.session_id,
            "role": message.role,
            "content": message.content,
            "timestamp": _isoformat_or_none(message.timestamp),
            "tokens": message.tokens_used,
            "model": message.model,
            "agentSteps": tool_trace,
            "memorySources": memory_trace,
        }

    def save_message(self, session_id: str, role: str, content: str,
                     tokens: int = 0, model: str = "", workspace_id: str = "default",
                     tool_trace: list[dict[str, Any]] | None = None,
                     memory_trace: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        """保存聊天消息

        Args:
            session_id: 会话 ID
            role: 角色（user/assistant）
            content: 消息内容
            tokens: 使用的 token 数
            model: 使用的模型

        Raises:
            DatabaseError: 保存失败时抛出
        """
        session = self.SessionLocal()
        try:
            normalized_workspace_id = self._require_workspace(session, workspace_id)
            # 创建消息记录
            msg = ChatMessage(
                session_id=session_id,
                role=role,
                content=content,
                tokens_used=tokens,
                model=model,
                tool_trace=json.dumps(tool_trace, ensure_ascii=False) if tool_trace else None,
                memory_trace=json.dumps(memory_trace, ensure_ascii=False) if memory_trace else None,
            )
            session.add(msg)

            # 更新或创建会话
            chat_session = session.query(ChatSession).filter_by(id=session_id).first()
            if not chat_session:
                chat_session = ChatSession(
                    id=session_id,
                    workspace_id=normalized_workspace_id,
                    title=f"Chat {datetime.now(UTC).strftime('%Y-%m-%d %H:%M:%S')}",
                    pinned=False,
                    message_count=0,
                    total_tokens=0,
                )
                session.add(chat_session)
            elif not chat_session.workspace_id:
                chat_session.workspace_id = normalized_workspace_id
            elif chat_session.workspace_id != normalized_workspace_id:
                raise DatabaseError(
                    f"session_workspace_mismatch: {session_id} belongs to {chat_session.workspace_id}, not {normalized_workspace_id}"
                )

            chat_session.message_count = (chat_session.message_count or 0) + 1
            chat_session.total_tokens = (chat_session.total_tokens or 0) + tokens
            chat_session.updated_at = datetime.now(UTC)

            session.flush()
            saved_message = self._message_to_record(msg)
            session.commit()
            logger.debug(f"Message saved: {session_id} - {role}")
            return saved_message
        except Exception as exc:
            logger.exception(f"Failed to save message: {exc}")
            session.rollback()
            raise DatabaseError(f"failed_to_save_message: {exc}") from exc
        finally:
            session.close()

    def save_message_pair(
        self,
        session_id: str,
        user_content: str,
        assistant_content: str,
        *,
        model: str = "",
        workspace_id: str = "default",
        tool_trace: list[dict[str, Any]] | None = None,
        memory_trace: list[dict[str, Any]] | None = None,
        turn_idempotency_key: str | None = None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        """Persist one user/assistant turn atomically and in conversation order."""
        session = self.SessionLocal()
        normalized_workspace_id = self._normalize_workspace_id(workspace_id)
        normalized_turn_key = str(turn_idempotency_key or "").strip() or None

        def load_existing_pair() -> tuple[dict[str, Any], dict[str, Any]] | None:
            existing = session.query(ChatMessage) \
                .join(ChatSession, ChatSession.id == ChatMessage.session_id) \
                .filter(
                    ChatMessage.turn_idempotency_key == normalized_turn_key,
                    ChatSession.workspace_id == normalized_workspace_id,
                ) \
                .order_by(ChatMessage.id.asc()) \
                .all()
            by_role = {message.role: message for message in existing}
            if "user" in by_role and "assistant" in by_role:
                return (
                    self._message_to_record(by_role["user"]),
                    self._message_to_record(by_role["assistant"]),
                )
            if existing:
                raise DatabaseError("incomplete_turn_message_pair: existing idempotent turn is partial")
            return None

        try:
            normalized_workspace_id = self._require_workspace(session, normalized_workspace_id)
            if normalized_turn_key is not None:
                existing_pair = load_existing_pair()
                if existing_pair is not None:
                    return existing_pair
            chat_session = session.query(ChatSession).filter_by(id=session_id).first()
            if not chat_session:
                chat_session = ChatSession(
                    id=session_id,
                    workspace_id=normalized_workspace_id,
                    title=f"Chat {datetime.now(UTC).strftime('%Y-%m-%d %H:%M:%S')}",
                    pinned=False,
                    message_count=0,
                    total_tokens=0,
                )
                session.add(chat_session)
            elif not chat_session.workspace_id:
                chat_session.workspace_id = normalized_workspace_id
            elif chat_session.workspace_id != normalized_workspace_id:
                raise DatabaseError(
                    f"session_workspace_mismatch: {session_id} belongs to "
                    f"{chat_session.workspace_id}, not {normalized_workspace_id}"
                )

            user_message = ChatMessage(
                session_id=session_id,
                role="user",
                content=user_content,
                tokens_used=0,
                model=model,
                turn_idempotency_key=normalized_turn_key,
            )
            assistant_message = ChatMessage(
                session_id=session_id,
                role="assistant",
                content=assistant_content,
                tokens_used=0,
                model=model,
                turn_idempotency_key=normalized_turn_key,
                tool_trace=json.dumps(tool_trace, ensure_ascii=False) if tool_trace else None,
                memory_trace=json.dumps(memory_trace, ensure_ascii=False) if memory_trace else None,
            )
            session.add_all([user_message, assistant_message])
            chat_session.message_count = (chat_session.message_count or 0) + 2
            chat_session.updated_at = datetime.now(UTC)
            session.flush()
            records = (
                self._message_to_record(user_message),
                self._message_to_record(assistant_message),
            )
            session.commit()
            logger.debug("Message pair saved: %s", session_id)
            return records
        except IntegrityError as exc:
            session.rollback()
            if normalized_turn_key is not None:
                try:
                    existing_pair = load_existing_pair()
                except DatabaseError:
                    raise
                if existing_pair is not None:
                    logger.info("Message pair already committed for turn key: %s", normalized_turn_key)
                    return existing_pair
            logger.exception("Failed to save message pair due to integrity error: %s", exc)
            raise DatabaseError(f"failed_to_save_message_pair: {exc}") from exc
        except Exception as exc:
            logger.exception("Failed to save message pair: %s", exc)
            session.rollback()
            raise DatabaseError(f"failed_to_save_message_pair: {exc}") from exc
        finally:
            session.close()

    def get_message_pair_by_turn_idempotency_key(
        self,
        turn_idempotency_key: str,
        *,
        workspace_id: str = "default",
    ) -> tuple[dict[str, Any], dict[str, Any]] | None:
        """Load the authoritative chat pair for a committed semantic turn."""
        normalized_turn_key = str(turn_idempotency_key or "").strip()
        if not normalized_turn_key:
            return None
        normalized_workspace_id = self._normalize_workspace_id(workspace_id)
        session = self.SessionLocal()
        try:
            existing = session.query(ChatMessage)\
                .join(ChatSession, ChatSession.id == ChatMessage.session_id)\
                .filter(
                    ChatMessage.turn_idempotency_key == normalized_turn_key,
                    ChatSession.workspace_id == normalized_workspace_id,
                )\
                .order_by(ChatMessage.id.asc())\
                .all()
            if not existing:
                return None
            by_role = {message.role: message for message in existing}
            if "user" not in by_role or "assistant" not in by_role:
                raise DatabaseError(
                    "incomplete_turn_message_pair: existing idempotent turn is partial"
                )
            return (
                self._message_to_record(by_role["user"]),
                self._message_to_record(by_role["assistant"]),
            )
        except DatabaseError:
            raise
        except Exception as exc:
            logger.exception("Failed to load message pair for turn %s", normalized_turn_key)
            raise DatabaseError(f"failed_to_load_turn_message_pair: {exc}") from exc
        finally:
            session.close()

    def get_chat_history(
        self,
        session_id: str,
        limit: int = 100,
        workspace_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """获取聊天历史

        Args:
            session_id: 会话 ID
            limit: 返回的最大消息数

        Returns:
            消息列表

        Raises:
            DatabaseError: 查询失败时抛出
        """
        session = self.SessionLocal()
        try:
            normalized_limit = min(max(int(limit), 1), 1000)
            query = session.query(ChatMessage).filter(ChatMessage.session_id == session_id)
            if workspace_id is not None:
                normalized_workspace_id = self._normalize_workspace_id(workspace_id)
                query = query.join(ChatSession, ChatSession.id == ChatMessage.session_id).filter(
                    ChatSession.workspace_id == normalized_workspace_id
                )
            messages = query.order_by(ChatMessage.timestamp.asc()).limit(normalized_limit).all()

            records: list[dict[str, Any]] = []
            for message in messages:
                metadata = self._message_to_record(message)
                records.append({
                    "id": message.id,
                    "role": message.role,
                    "content": message.content,
                    "timestamp": _isoformat_or_none(message.timestamp),
                    "tokens": message.tokens_used,
                    "model": message.model,
                    **({"agentSteps": metadata["agentSteps"]} if metadata["agentSteps"] else {}),
                    **({"memorySources": metadata["memorySources"]} if metadata["memorySources"] else {}),
                })
            return records
        except Exception as exc:
            logger.exception(f"Failed to get chat history: {exc}")
            raise DatabaseError(f"failed_to_get_chat_history: {exc}") from exc
        finally:
            session.close()

    def update_message_metadata(
        self,
        message_id: int,
        *,
        tool_trace: list[dict[str, Any]] | None = None,
        memory_trace: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        session = self.SessionLocal()
        try:
            message = session.query(ChatMessage).filter_by(id=message_id).first()
            if message is None:
                raise NotFoundError(f"message_not_found: {message_id}")
            if tool_trace is not None:
                message.tool_trace = json.dumps(tool_trace, ensure_ascii=False) if tool_trace else None
            if memory_trace is not None:
                message.memory_trace = json.dumps(memory_trace, ensure_ascii=False) if memory_trace else None
            session.commit()
            return self._message_to_record(message)
        except NotFoundError:
            session.rollback()
            raise
        except Exception as exc:
            session.rollback()
            raise DatabaseError(f"failed_to_update_message_metadata: {exc}") from exc
        finally:
            session.close()

    def get_message_session_id(self, message_id: int) -> str:
        """Return the session that owns a chat message."""
        session = self.SessionLocal()
        try:
            message = session.query(ChatMessage).filter_by(id=message_id).first()
            if not message:
                raise NotFoundError(f"message_not_found: {message_id}")
            return str(message.session_id)
        except NotFoundError:
            raise
        except Exception as exc:
            logger.exception(f"Failed to get message session: {exc}")
            raise DatabaseError(f"failed_to_get_message_session: {exc}") from exc
        finally:
            session.close()

    def delete_message(self, message_id: int, workspace_id: str | None = None) -> dict[str, Any]:
        """Delete one persisted message and update its parent session counters."""
        session = self.SessionLocal()
        try:
            query = session.query(ChatMessage).filter_by(id=message_id)
            if workspace_id is not None:
                query = query.join(ChatSession, ChatSession.id == ChatMessage.session_id).filter(
                    ChatSession.workspace_id == self._normalize_workspace_id(workspace_id)
                )
            message = query.first()
            if not message:
                raise NotFoundError(f"message_not_found: {message_id}")

            session_id = str(message.session_id)
            removed_tokens = int(message.tokens_used or 0)
            chat_session = session.query(ChatSession).filter_by(id=session_id).first()
            session.delete(message)
            if chat_session:
                chat_session.message_count = max(0, int(chat_session.message_count or 0) - 1)
                chat_session.total_tokens = max(0, int(chat_session.total_tokens or 0) - removed_tokens)
                chat_session.updated_at = datetime.now(UTC)
            session.commit()
            logger.info("Message deleted: %s", message_id)
            return {"message_id": message_id, "session_id": session_id}
        except NotFoundError:
            session.rollback()
            raise
        except Exception as exc:
            logger.exception(f"Failed to delete message: {exc}")
            session.rollback()
            raise DatabaseError(f"failed_to_delete_message: {exc}") from exc
        finally:
            session.close()

    def update_message(self, message_id: int, content: str, workspace_id: str | None = None) -> dict[str, Any]:
        """Update one persisted message body."""
        session = self.SessionLocal()
        try:
            query = session.query(ChatMessage).filter_by(id=message_id)
            if workspace_id is not None:
                query = query.join(ChatSession, ChatSession.id == ChatMessage.session_id).filter(
                    ChatSession.workspace_id == self._normalize_workspace_id(workspace_id)
                )
            message = query.first()
            if not message:
                raise NotFoundError(f"message_not_found: {message_id}")

            message.content = content
            chat_session = session.query(ChatSession).filter_by(id=message.session_id).first()
            if chat_session:
                chat_session.updated_at = datetime.now(UTC)
            session.commit()
            updated = self._message_to_record(message)
            logger.info("Message updated: %s", message_id)
            return updated
        except NotFoundError:
            session.rollback()
            raise
        except Exception as exc:
            logger.exception(f"Failed to update message: {exc}")
            session.rollback()
            raise DatabaseError(f"failed_to_update_message: {exc}") from exc
        finally:
            session.close()

    def delete_messages_after(self, message_id: int, workspace_id: str | None = None) -> dict[str, Any]:
        """Delete persisted messages after one message in the same session."""
        session = self.SessionLocal()
        try:
            query = session.query(ChatMessage).filter_by(id=message_id)
            if workspace_id is not None:
                query = query.join(ChatSession, ChatSession.id == ChatMessage.session_id).filter(
                    ChatSession.workspace_id == self._normalize_workspace_id(workspace_id)
                )
            message = query.first()
            if not message:
                raise NotFoundError(f"message_not_found: {message_id}")

            session_id = str(message.session_id)
            trailing_query = session.query(ChatMessage).filter(
                ChatMessage.session_id == session_id,
                ChatMessage.id > message_id,
            )
            if workspace_id is not None:
                trailing_query = trailing_query.join(ChatSession, ChatSession.id == ChatMessage.session_id).filter(
                    ChatSession.workspace_id == self._normalize_workspace_id(workspace_id)
                )
            trailing_messages = trailing_query.all()
            deleted_count = len(trailing_messages)
            removed_tokens = sum(int(item.tokens_used or 0) for item in trailing_messages)
            for item in trailing_messages:
                session.delete(item)

            chat_session = session.query(ChatSession).filter_by(id=session_id).first()
            if chat_session:
                chat_session.message_count = max(0, int(chat_session.message_count or 0) - deleted_count)
                chat_session.total_tokens = max(0, int(chat_session.total_tokens or 0) - removed_tokens)
                chat_session.updated_at = datetime.now(UTC)
            session.commit()
            logger.info("Messages after %s deleted: %s", message_id, deleted_count)
            return {"message_id": message_id, "session_id": session_id, "deleted_count": deleted_count}
        except NotFoundError:
            session.rollback()
            raise
        except Exception as exc:
            logger.exception(f"Failed to delete trailing messages: {exc}")
            session.rollback()
            raise DatabaseError(f"failed_to_delete_trailing_messages: {exc}") from exc
        finally:
            session.close()

    def clear_session_messages(self, session_id: str, workspace_id: str | None = None) -> dict[str, Any]:
        """Delete all messages from a session while keeping the session record."""
        session = self.SessionLocal()
        try:
            session_query = session.query(ChatSession).filter_by(id=session_id)
            if workspace_id is not None:
                session_query = session_query.filter_by(workspace_id=self._normalize_workspace_id(workspace_id))
            chat_session = session_query.first()
            if not chat_session:
                raise NotFoundError(f"session_not_found: {session_id}")

            deleted_count = session.query(ChatMessage).filter_by(session_id=session_id).delete(synchronize_session=False)
            chat_session.message_count = 0
            chat_session.total_tokens = 0
            chat_session.updated_at = datetime.now(UTC)
            session.commit()
            logger.info("Session messages cleared: %s (%s messages)", session_id, deleted_count)
            return {"session_id": session_id, "deleted_count": int(deleted_count or 0)}
        except NotFoundError:
            session.rollback()
            raise
        except Exception as exc:
            logger.exception(f"Failed to clear session messages: {exc}")
            session.rollback()
            raise DatabaseError(f"failed_to_clear_session_messages: {exc}") from exc
        finally:
            session.close()
