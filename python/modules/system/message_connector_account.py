from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from .connector_transport import validate_bridge_url as _validate_bridge_url
from .message_connector_types import (
    MessageConnectorError,
    _bounded_text,
    _normalize_qq_config,
    _text,
)

_REMOVED_OFFICIAL_FIELDS = frozenset({
    "botToken",
    "clearBotToken",
    "webhookSecret",
    "clearWebhookSecret",
    "publicKey",
    "clearPublicKey",
    "appId",
    "clearAppId",
    "appSecret",
    "clearAppSecret",
    "apiBaseUrl",
    "clearApiBaseUrl",
})


class MessageConnectorAccountMixin:
    """Account binding and connector configuration lifecycle."""

    def login_account(self, connector_id: str) -> dict[str, Any]:
        connector_id = _text(connector_id).lower()
        if connector_id not in {"qq", "wechat"}:
            raise MessageConnectorError("account_mode_not_supported", "仅 QQ/微信支持个人账号兼容桥", status_code=409)
        try:
            result = self._bridge_call(connector_id, "login", {"platform": connector_id, "protocol": self._bridge_protocol(connector_id)})
        except MessageConnectorError as exc:
            self._account_last_error[connector_id] = exc.code
            raise
        account = dict(self._config.get(connector_id, {}))
        state = _text(result.get("state") or result.get("status")) or "awaiting_scan"
        account["loginState"] = state if state in {"connected", "awaiting_scan", "signed_out", "error"} else "awaiting_scan"
        account["accountId"] = _bounded_text(result.get("account_id") or result.get("accountId"), 256)
        account["accountName"] = _bounded_text(result.get("account_name") or result.get("accountName") or result.get("nickname"), 256)
        self._account_login_urls[connector_id] = _bounded_text(result.get("login_url") or result.get("loginUrl") or result.get("qr_url") or result.get("qrUrl"), 2048) or None
        if account["loginState"] == "connected":
            self._account_login_urls[connector_id] = None
        self._config[connector_id] = account
        self._account_last_error[connector_id] = "bridge_provider_error" if _text(result.get("error")) else None
        self._save_disabled()
        return self.account_status(connector_id) or {}

    def refresh_account_status(self, connector_id: str) -> dict[str, Any] | None:
        connector_id = _text(connector_id).lower()
        if connector_id not in {"qq", "wechat"}:
            return None
        try:
            result = self._bridge_call(connector_id, "status")
        except MessageConnectorError as exc:
            self._account_last_error[connector_id] = exc.code
            return self.account_status(connector_id)
        account = dict(self._config.get(connector_id, {}))
        state = _text(result.get("state") or result.get("status")) or "signed_out"
        account["loginState"] = state if state in {"connected", "awaiting_scan", "signed_out", "error"} else "error"
        for key, aliases in (("accountId", ("account_id", "accountId")), ("accountName", ("account_name", "accountName", "nickname"))):
            for alias in aliases:
                if result.get(alias):
                    account[key] = _bounded_text(result.get(alias), 256)
                    break
        self._config[connector_id] = account
        self._account_last_error[connector_id] = "bridge_provider_error" if _text(result.get("error")) else None
        self._save_disabled()
        return self.account_status(connector_id)

    def logout_account(self, connector_id: str) -> dict[str, Any] | None:
        connector_id = _text(connector_id).lower()
        if connector_id not in {"qq", "wechat"}:
            return None
        self._bridge_call(connector_id, "logout")
        account = dict(self._config.get(connector_id, {}))
        account.update({"loginState": "signed_out", "accountId": "", "accountName": ""})
        self._config[connector_id] = account
        self._account_login_urls[connector_id] = None
        self._account_last_error[connector_id] = None
        self._save_disabled()
        return self.account_status(connector_id)

    def unbind_account(self, connector_id: str) -> dict[str, Any] | None:
        """Clear account credentials while preserving callback verification config."""

        connector_id = _text(connector_id).lower()
        if connector_id not in {"qq", "wechat"}:
            return None
        existing = dict(self._config.get(connector_id, {}))
        existing["enabled"] = False
        existing["bridgeUrl"] = ""
        existing["bridgeProtocol"] = "generic"
        existing["bridgeToken"] = ""
        existing["accountId"] = ""
        existing["accountName"] = ""
        existing["loginState"] = "signed_out"
        self._config[connector_id] = existing
        self._disabled.add(connector_id)
        self._account_last_error[connector_id] = None
        self._save_disabled()
        return self.account_status(connector_id)

    def update_config(self, connector_id: str, payload: Mapping[str, Any]) -> dict[str, Any] | None:
        connector_id = _text(connector_id).lower()
        if connector_id not in self._CONNECTOR_ORDER:
            return None
        existing = dict(self._config.get(connector_id, {}))
        if connector_id == "qq":
            existing.update(_normalize_qq_config({**existing, **payload}, strict=True))
        if connector_id in {"qq", "wechat"} and _REMOVED_OFFICIAL_FIELDS.intersection(payload):
            raise MessageConnectorError("official_connector_removed", "QQ/微信仅支持个人账号兼容桥，官方连接器已移除", status_code=422)
        for field, limit in (("botToken", 512), ("webhookSecret", 256), ("publicKey", 64), ("bridgeUrl", 512), ("bridgeProtocol", 32), ("bridgeToken", 512)):
            clear_field = f"clear{field[0].upper()}{field[1:]}"
            if payload.get(clear_field) is True:
                existing[field] = ""
                continue
            if field in payload:
                existing[field] = _bounded_text(payload.get(field), limit)
        if connector_id in {"qq", "wechat"} and "bridgeUrl" in payload:
            try:
                existing["bridgeUrl"] = _validate_bridge_url(payload.get("bridgeUrl"))
            except ValueError as exc:
                raise MessageConnectorError("invalid_bridge_url", "bridge URL is invalid", status_code=422) from exc
        if "enabled" in payload:
            existing["enabled"] = bool(payload.get("enabled"))
        if connector_id in {"qq", "wechat"}:
            requested_mode = _text(payload.get("accountMode"))
            if requested_mode and requested_mode != "personal_bridge":
                raise MessageConnectorError("personal_bridge_only", "QQ/微信仅支持个人账号兼容桥模式", status_code=422)
            existing["accountMode"] = "personal_bridge"
            existing["bridgeProtocol"] = (
                (_text(existing.get("bridgeProtocol")) or "generic").lower()
                if connector_id == "qq" else "generic"
            )
        if connector_id == "discord" and existing.get("publicKey"):
            key = _text(existing["publicKey"]).lower()
            try:
                valid_key = len(bytes.fromhex(key)) == 32
            except ValueError:
                valid_key = False
            if not valid_key:
                raise MessageConnectorError("invalid_public_key", "Discord Public Key 必须是 64 位十六进制字符串")
            existing["publicKey"] = key
        if existing.get("enabled"):
            token = _text(existing.get("botToken")) or self._env.get(f"YUIZAKI_{connector_id.upper()}_BOT_TOKEN", "").strip()
            webhook_secret = _text(existing.get("webhookSecret")) or self._env.get("YUIZAKI_TELEGRAM_WEBHOOK_SECRET", "").strip()
            public_key = _text(existing.get("publicKey")) or self._env.get("YUIZAKI_DISCORD_PUBLIC_KEY", "").strip()
            bridge_token = _text(existing.get("bridgeToken")) or self._env.get(f"YUIZAKI_{connector_id.upper()}_BRIDGE_TOKEN", "").strip()
            if connector_id == "telegram" and not token:
                raise MessageConnectorError("missing_bot_token", "启用 Telegram 前必须配置 Bot Token")
            if connector_id == "telegram" and not webhook_secret:
                raise MessageConnectorError("missing_webhook_secret", "启用 Telegram 前必须配置 webhook secret")
            if connector_id == "discord" and not public_key:
                raise MessageConnectorError("missing_public_key", "启用 Discord 前必须配置 Public Key")
            if connector_id in {"qq", "wechat"} and not (_text(existing.get("bridgeUrl")) or self._env.get(f"YUIZAKI_{connector_id.upper()}_BRIDGE_URL", "").strip()):
                raise MessageConnectorError("missing_bridge_url", "启用个人账号兼容桥前必须配置桥地址")
            if connector_id in {"qq", "wechat"} and not bridge_token:
                raise MessageConnectorError("missing_bridge_token", "启用个人账号兼容桥前必须配置桥 token")
        if existing.get("enabled"):
            self._disabled.discard(connector_id)
        self._config[connector_id] = existing
        self._save_disabled()
        return self.config_snapshot(connector_id)
