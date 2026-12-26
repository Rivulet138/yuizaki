"""Durable chat exchange persistence for the Socket.IO boundary."""
from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any, Protocol, runtime_checkable

from socket_server_payloads import _optional_int

logger = logging.getLogger("socket-server")


class ChatPersistenceError(RuntimeError):
    """Raised when a legacy socket turn cannot be durably stored."""


@runtime_checkable
class MessagePairWriter(Protocol):
    def __call__(
        self,
        session_id: str,
        user_content: str,
        assistant_content: str,
        *,
        model: str,
        workspace_id: str,
        turn_idempotency_key: str | None,
    ) -> tuple[Mapping[str, object], Mapping[str, object]]: ...


def persist_chat_exchange(
    db_repo: Any,
    *,
    session_id: str,
    workspace_id: str | None,
    messages: list[dict[str, str]],
    assistant_text: str,
    model: str | None = None,
    turn_id: str | None = None,
) -> dict[str, int | None]:
    """Persist one user/assistant exchange with pair-write fallback."""
    if db_repo is None:
        raise ChatPersistenceError("database repository is unavailable")

    user_text = ""
    for item in reversed(messages):
        if item.get("role") == "user":
            user_text = str(item.get("content") or "").strip()
            break

    try:
        user_record: Mapping[str, object] | None = None
        assistant_record: Mapping[str, object] | None = None
        save_message_pair = getattr(db_repo, "save_message_pair", None)
        if user_text and assistant_text.strip() and isinstance(save_message_pair, MessagePairWriter):
            user_record, assistant_record = save_message_pair(
                session_id,
                user_text,
                assistant_text,
                model=model or "",
                workspace_id=workspace_id or "default",
                turn_idempotency_key=turn_id,
            )
        else:
            if user_text:
                user_record = db_repo.save_message(session_id, "user", user_text, workspace_id=workspace_id or "default")
            if assistant_text.strip():
                assistant_record = db_repo.save_message(
                    session_id,
                    "assistant",
                    assistant_text,
                    model=model or "",
                    workspace_id=workspace_id or "default",
                )
        return {
            "user_message_id": _optional_int(user_record.get("id") if user_record else None),
            "assistant_message_id": _optional_int(assistant_record.get("id") if assistant_record else None),
        }
    except Exception as exc:
        logger.exception("Failed to persist chat exchange for session %s", session_id)
        raise ChatPersistenceError("chat exchange persistence failed") from exc
