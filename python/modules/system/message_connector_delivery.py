"""Message connector reply delivery behavior."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from urllib.error import HTTPError
from urllib.parse import quote

from .message_connector_types import ConnectorMessage, _bounded_text


class MessageConnectorDeliveryMixin:
    def send_reply(self, message: ConnectorMessage, reply: str) -> Mapping[str, Any]:
        reply = _bounded_text(reply, 4000)
        if not reply:
            return {"sent": False, "reason": "empty_reply"}
        connector_id = message.connector_id
        if connector_id in {"qq", "wechat"}:
            base_url = self._bridge_url(connector_id).rstrip("/")
            headers = self._bridge_request_headers(connector_id)
            protocol = self._bridge_protocol(connector_id)
            if connector_id == "qq" and protocol == "onebot11":
                group_id = message.reply_target.get("group_id")
                endpoint = f"{base_url}/send_group_msg" if group_id else f"{base_url}/send_private_msg"
                payload = {"group_id": group_id, "message": reply} if group_id else {"user_id": message.reply_target.get("user_id") or message.external_user_id, "message": reply}
                # Agent output is plain text; never execute generated CQ segments.
                payload["auto_escape"] = True
            elif connector_id == "qq" and protocol == "onebot12":
                group_id = message.reply_target.get("group_id")
                endpoint = base_url
                payload = {
                    "action": "send_message",
                    "params": {
                        "detail_type": "group" if group_id else "private",
                        "group_id" if group_id else "user_id": group_id or message.external_user_id,
                        "message": [{"type": "text", "data": {"text": reply}}],
                    },
                }
            else:
                endpoint = f"{base_url}/send"
                payload = {"platform": connector_id, "conversation_id": message.conversation_id, "user_id": message.external_user_id, "text": reply}
            try:
                result = self._http_post(endpoint, headers, payload)
            except HTTPError:
                return {"ok": False, "sent": False, "reason": "provider_rejected"}
            except Exception:
                if connector_id != "qq":
                    raise
                # The transport may have sent the POST before losing the
                # response. Retrying cannot safely infer the external effect.
                return {"ok": False, "sent": False, "outcome": "unknown"}
            if connector_id != "qq" or protocol == "generic":
                return result
            if not isinstance(result, Mapping):
                return {"ok": False, "sent": False, "reason": "provider_rejected"}
            status_code = result.get("status_code")
            http_ok = status_code is None or (type(status_code) is int and 200 <= status_code < 300)
            retcode = result.get("retcode")
            valid_code = type(retcode) is int
            ok = http_ok and valid_code and result.get("status") == "ok" and retcode == 0
            unknown = http_ok and valid_code and protocol == "onebot11" and result.get("status") == "async" and retcode == 1
            return {
                **result, "ok": ok, "sent": ok,
                "outcome": "unknown" if unknown else ("delivered" if ok else "failed"),
            }
        token = self._token(connector_id)
        if connector_id == "telegram":
            payload: dict[str, Any] = {"chat_id": message.reply_target["chat_id"], "text": reply}
            thread_id = message.reply_target.get("message_thread_id")
            if thread_id:
                payload["message_thread_id"] = thread_id
            return self._http_post(
                f"https://api.telegram.org/bot{quote(token, safe='')}/sendMessage",
                {},
                payload,
            )
        interaction_id = message.reply_target.get("interaction_id", "")
        interaction_token = message.reply_target.get("interaction_token", "")
        if interaction_id and interaction_token:
            if not self._discord_interaction_expired(message):
                return self._http_patch(
                    self._discord_original_response_url(message),
                    {},
                    {"content": _bounded_text(reply, 2000), "allowed_mentions": {"parse": []}},
                )
            token = self._token("discord")
            channel_id = message.reply_target.get("channel_id", "")
            if not token or not channel_id:
                return {
                    "ok": False,
                    "sent": False,
                    "status_code": 410,
                    "reason": "interaction_token_expired",
                }
            return self._http_post(
                f"https://discord.com/api/v10/channels/{quote(channel_id, safe='')}/messages",
                {"Authorization": f"Bot {token}"},
                {
                    "content": _bounded_text(reply, 2000),
                    "allowed_mentions": {"parse": []},
                },
            )
        channel_id = message.reply_target.get("channel_id", "")
        return self._http_post(
            f"https://discord.com/api/v10/channels/{quote(channel_id, safe='')}/messages",
            {"Authorization": f"Bot {token}"},
            {"content": _bounded_text(reply, 2000), "allowed_mentions": {"parse": []}},
        )

    def update_deferred_status(self, message: ConnectorMessage, status: str) -> Mapping[str, Any]:
        """Best-effort convergence for Discord's visible deferred response."""

        if message.connector_id != "discord" or not message.reply_target.get("interaction_token"):
            return {"ok": False, "sent": False, "reason": "not_deferred_interaction"}
        if self._discord_interaction_expired(message):
            return {"ok": False, "sent": False, "status_code": 410, "reason": "interaction_token_expired"}
        content = {
            "cancelled": "已停止处理。",
            "failed": "处理失败，请在 Yuizaki 连接器面板中重试。",
            "unknown": "处理未完成，最终结果尚未确认。",
        }.get(status, "处理未完成。")
        return self._http_patch(
            self._discord_original_response_url(message),
            {},
            {"content": content, "allowed_mentions": {"parse": []}},
        )

    def _discord_original_response_url(self, message: ConnectorMessage) -> str:
        application_id = quote(message.reply_target.get("application_id", ""), safe="")
        interaction_token = quote(message.reply_target.get("interaction_token", ""), safe="")
        return f"https://discord.com/api/v10/webhooks/{application_id}/{interaction_token}/messages/@original"

    def _discord_interaction_expired(self, message: ConnectorMessage) -> bool:
        try:
            expires_at = float(message.reply_target.get("interaction_expires_at", "0"))
        except (TypeError, ValueError):
            return True
        return expires_at <= 0 or self._clock() >= expires_at
