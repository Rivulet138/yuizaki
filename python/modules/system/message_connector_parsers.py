from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping
from typing import Any

from .message_connector_types import (
    ConnectorMessage,
    MessageConnectorError,
    _bounded_text,
    _normalize_qq_config,
    _text,
)


def parse_bridge_message(
    connector_id: str,
    payload: Mapping[str, Any],
    *,
    qq_config: Mapping[str, Any] | None = None,
) -> ConnectorMessage | None:
    event_id = _text(payload.get("id") or payload.get("event_id") or payload.get("message_id"))
    raw_sender = payload.get("sender")
    sender: Mapping[str, Any] = raw_sender if isinstance(raw_sender, Mapping) else {}
    self_id = _text(payload.get("self_id"))
    if connector_id == "qq":
        if "post_type" in payload and payload["post_type"] not in ("message", "message_sent"):
            return None
        if self_id and self_id in {_text(payload.get("user_id")), _text(sender.get("user_id"))}:
            return None
    user_id = _text(payload.get("user_id") or payload.get("openid") or payload.get("from_user") or sender.get("user_id"))
    group_id = _text(payload.get("group_id") or payload.get("channel_id") or payload.get("conversation_id"))
    raw_message = payload.get("message") or payload.get("text") or payload.get("content")
    metadata: dict[str, Any] = {}
    mentioned = False
    if connector_id == "qq" and isinstance(raw_message, str):
        # Parse CQ before unescaping: escaped brackets are literal text,
        # never a synthetic mention or media segment.
        def unescape(value: str) -> str:
            return value.replace("&#44;", ",").replace("&#91;", "[").replace("&#93;", "]").replace("&amp;", "&")

        segments: list[dict[str, Any]] = []
        offset = 0
        for match in re.finditer(r"\[CQ:([^,\[\]]+)((?:,[^\[\]]*)?)\]", raw_message):
            segments.append({"type": "text", "data": {"text": unescape(raw_message[offset:match.start()])}})
            data = {}
            for parameter in match[2].lstrip(",").split(","):
                key, separator, value = parameter.partition("=")
                if separator:
                    data[key] = unescape(value)
            segments.append({"type": match[1], "data": data})
            offset = match.end()
        segments.append({"type": "text", "data": {"text": unescape(raw_message[offset:])}})
        raw_message = segments
    if connector_id == "qq" and isinstance(raw_message, list):
        parts: list[str] = []
        media = {"image": "[图片]", "record": "[语音]", "voice": "[语音]", "file": "[文件]"}
        for segment in raw_message:
            if not isinstance(segment, Mapping):
                continue
            data = segment.get("data")
            if not isinstance(data, Mapping):
                continue
            kind = segment.get("type")
            if kind == "at":
                mentioned = mentioned or bool(self_id and _text(data.get("qq")) == self_id)
            elif kind == "reply":
                reply_id = _text(data.get("id"))
                if reply_id:
                    metadata["reply_id"] = reply_id
            elif kind == "text":
                parts.append(str(data.get("text") or ""))
            elif isinstance(kind, str) and kind in media:
                parts.append(media[kind])
        raw_message = "".join(parts)
    elif isinstance(raw_message, list):
        raw_message = "".join(_text(item.get("data", {}).get("text")) if isinstance(item, Mapping) and isinstance(item.get("data"), Mapping) else _text(item) for item in raw_message)
    text = _bounded_text(raw_message, 4000)
    if connector_id == "qq":
        config = _normalize_qq_config(qq_config or {})
        if group_id and config["mentionRequired"] and not mentioned:
            return None
        # Nonempty prefixes are an additional trigger in both private and
        # group chats, not an alternative to a required group mention.
        # Strip the longest matching prefix before creating the turn.
        prefixes = config["prefixes"]
        if prefixes:
            prefix = next((item for item in sorted(prefixes, key=len, reverse=True) if text.startswith(item)), None)
            if prefix is None:
                return None
            text = text[len(prefix):].strip()
    conversation_id = group_id or user_id
    if not event_id and payload.get("time") is not None:
        identity = json.dumps(
            [connector_id, self_id, group_id, user_id, payload.get("time"),
             payload.get("message") or payload.get("text") or payload.get("content")],
            ensure_ascii=False, sort_keys=True, separators=(",", ":"),
        )
        event_id = "fallback:" + hashlib.sha256(identity.encode("utf-8")).hexdigest()
    if not event_id or not text or not conversation_id:
        return None
    return ConnectorMessage(connector_id=connector_id, event_id=event_id, session_id=f"connector:{connector_id}:{'group' if group_id else 'user'}:{conversation_id}", external_user_id=user_id or "unknown", conversation_id=conversation_id, text=text, reply_target={"user_id": user_id, "group_id": group_id, "conversation_id": conversation_id}, metadata=metadata)


def parse_telegram_message(payload: Mapping[str, Any]) -> ConnectorMessage | None:
    message = payload.get("message") or payload.get("edited_message")
    if not isinstance(message, Mapping):
        return None
    text = _bounded_text(message.get("text") or message.get("caption"), 4000)
    raw_chat = message.get("chat")
    chat: Mapping[str, Any] = raw_chat if isinstance(raw_chat, Mapping) else {}
    raw_sender = message.get("from")
    sender: Mapping[str, Any] = raw_sender if isinstance(raw_sender, Mapping) else {}
    chat_id = _text(chat.get("id"))
    if not text or not chat_id:
        return None
    event_id = _text(payload.get("update_id"))
    if not event_id:
        raise MessageConnectorError("invalid_update", "Telegram Update 缺少 update_id")
    return ConnectorMessage(
        connector_id="telegram",
        event_id=event_id,
        session_id=f"connector:telegram:chat:{chat_id}",
        external_user_id=_text(sender.get("id")) or "unknown",
        conversation_id=chat_id,
        text=text,
        reply_target={
            "chat_id": chat_id,
            "message_thread_id": _text(message.get("message_thread_id")),
        },
    )


def parse_discord_interaction(
    payload: Mapping[str, Any], *, received_at: float
) -> ConnectorMessage | None:
    if payload.get("type") == 1:  # Discord PING is handled by the route.
        return None
    interaction_data = payload.get("data") if isinstance(payload.get("data"), Mapping) else None
    interaction_type = payload.get("type")
    if interaction_type in {2, 3, 5} and interaction_data is not None:
        if interaction_type == 2:
            command = _text(interaction_data.get("name"))
            options = interaction_data.get("options") if isinstance(interaction_data.get("options"), list) else []
            suffix = " ".join(_text(item.get("value")) for item in options if isinstance(item, Mapping) and _text(item.get("value")))
            text = _bounded_text(f"/{command} {suffix}".strip(), 4000)
        elif interaction_type == 3:
            text = _bounded_text(f"component:{_text(interaction_data.get('custom_id'))}", 4000)
        else:
            components = interaction_data.get("components") if isinstance(interaction_data.get("components"), list) else []
            values: list[str] = []
            for row in components:
                if not isinstance(row, Mapping) or not isinstance(row.get("components"), list):
                    continue
                values.extend(
                    f"{_text(item.get('custom_id'))}={_text(item.get('value'))}"
                    for item in row["components"]
                    if isinstance(item, Mapping) and _text(item.get("custom_id")) and _text(item.get("value"))
                )
            text = _bounded_text("modal:" + " ".join(values), 4000)
        channel_id = _text(payload.get("channel_id"))
        application_id = _text(payload.get("application_id"))
        interaction_token = _text(payload.get("token"))
        user = payload.get("member") if isinstance(payload.get("member"), Mapping) else payload.get("user")
        user = user if isinstance(user, Mapping) else {}
        user_id = _text(user.get("user", {}).get("id")) if isinstance(user.get("user"), Mapping) else _text(user.get("id"))
        event_id = _text(payload.get("id"))
        if not text or not channel_id or not event_id or not application_id or not interaction_token:
            raise MessageConnectorError("invalid_interaction", "Discord Interaction 缺少必要身份字段")
        return ConnectorMessage(
            connector_id="discord",
            event_id=event_id,
            session_id=f"connector:discord:channel:{channel_id}",
            external_user_id=user_id or "unknown",
            conversation_id=channel_id,
            text=text,
            reply_target={
                "interaction_id": event_id,
                "interaction_token": interaction_token,
                "application_id": application_id,
                "channel_id": channel_id,
                "interaction_expires_at": str(
                    float(received_at) + 15 * 60
                ),
            },
        )
    # Ordinary Discord messages require a Gateway client. This adapter is
    # intentionally interaction-only until that host runtime exists.
    return None
