"""Settings queries and serialized access to the settings store."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Protocol, cast

from fastapi import HTTPException

from .dynamic_config import redact_sensitive_config_value
from .settings_api_credentials import mask_sensitive_settings
from .settings_models import (
    SettingsHistoryResponse,
    SettingsMetadataResponse,
    SettingValueResponse,
)
from .settings_schema import PersistedSettingsSchema, validate_persisted_settings


class SettingsStoreProtocol(Protocol):
    def get_all(self) -> dict[str, object]: ...
    def replace(self, settings: dict[str, object]) -> None: ...
    def save(self) -> None: ...
    def get(self, key: str) -> object | None: ...
    def get_metadata(self) -> dict[str, object]: ...
    def reload_provider_credentials(self, credentials: dict[str, str]) -> int: ...


class DynamicConfigProtocol(Protocol):
    config: dict[str, object]

    async def update_batch(self, updates: dict[str, object]) -> bool: ...
    def get_all(self) -> dict[str, object]: ...
    def get_history(self, key: str | None, limit: int) -> list[dict[str, object]]: ...
    def rollback(self, steps: int) -> bool: ...
    def clear_history(self) -> None: ...


class SettingsAPIReads:
    """Read settings through the shared store lock."""

    settings_store: SettingsStoreProtocol
    dynamic_config: DynamicConfigProtocol
    _store_lock: asyncio.Lock

    def _validated_settings_dump(self) -> dict[str, object]:
        return validate_persisted_settings(self.settings_store.get_all()).model_dump()

    async def _run_store_call(self, callback: Callable[[], object]) -> object:
        async with self._store_lock:
            return await asyncio.to_thread(callback)

    async def _validated_settings_dump_async(self) -> dict[str, object]:
        return cast(dict[str, object], await self._run_store_call(self._validated_settings_dump))

    def _public_settings(self, settings: dict[str, object]) -> PersistedSettingsSchema:
        return PersistedSettingsSchema.model_validate(mask_sensitive_settings(settings))

    async def get_all_settings(self) -> PersistedSettingsSchema:
        settings = await self._validated_settings_dump_async()
        return self._public_settings(settings)

    async def get_setting(self, key: str) -> SettingValueResponse:
        value = await self._run_store_call(lambda: self.settings_store.get(key))
        if value is None:
            raise HTTPException(status_code=404, detail=f"Setting {key} not found")
        return SettingValueResponse(key=key, value=redact_sensitive_config_value(value, key))

    async def get_metadata(self) -> SettingsMetadataResponse:
        metadata = await self._run_store_call(self.settings_store.get_metadata)
        return SettingsMetadataResponse.model_validate(metadata)

    async def get_change_history(self, key: str | None = None, limit: int = 10) -> SettingsHistoryResponse:
        history = self.dynamic_config.get_history(key, limit)
        return SettingsHistoryResponse.model_validate({"history": history, "count": len(history)})
