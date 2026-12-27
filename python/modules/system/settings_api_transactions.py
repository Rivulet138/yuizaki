"""Settings writes, undo snapshots, and rollback under the commit lock."""

from __future__ import annotations

import asyncio
import logging
from copy import deepcopy
from typing import TypedDict, TypeGuard, cast

from fastapi import HTTPException
from pydantic import ValidationError

from .dynamic_config import redact_sensitive_config_value
from .settings_api_credentials import (
    SECRET_FIELD_NAMES,
    clear_changed_connection_secrets,
    drop_secret_placeholders,
    preserve_current_secrets,
)
from .settings_api_runtime import (
    RuntimeApplyResult,
    SettingsAPIRuntime,
    changed_runtime_updates,
)
from .settings_history_store import SettingsHistoryStore, SettingsHistoryStoreCorrupt
from .settings_models import SettingsMutationResponse, SettingsRollbackResponse
from .settings_schema import (
    PersistedSettingsSchema,
    merge_settings,
    validate_persisted_settings,
    validation_errors_to_detail,
)
from .settings_store import SETTINGS_SECRET_MASK

logger = logging.getLogger(f"{__package__}.settings_api")
activity_logger = logging.getLogger("yuizaki.activity")


class SettingsSaveResponse(SettingsMutationResponse):
    normalized_settings: PersistedSettingsSchema


class SettingsCommitResult(TypedDict):
    runtime_applied: list[str]
    runtime_changed: list[str]
    normalized_settings: PersistedSettingsSchema


def _is_settings_map(value: object) -> TypeGuard[dict[str, object]]:
    if not isinstance(value, dict):
        return False
    value_map = cast(dict[object, object], value)
    return all(isinstance(key, str) for key in value_map)


class SettingsAPITransactions(SettingsAPIRuntime):
    """Serialize settings changes with their undo snapshots and runtime updates."""

    _settings_history: SettingsHistoryStore

    def _replace_and_save_settings(self, settings: dict[str, object]) -> None:
        self.settings_store.replace(settings)
        self.settings_store.save()

    def _normalize_set_payload(self, key: str, value: object) -> dict[str, object]:
        keys = key.split(".")
        payload: dict[str, object] = {}
        current = payload
        for part in keys[:-1]:
            next_level: dict[str, object] = {}
            current[part] = next_level
            current = next_level
        current[keys[-1]] = value
        return payload

    def _value_for_key(self, settings: dict[str, object], key: str) -> object:
        current: object = settings
        for part in key.split("."):
            if not _is_settings_map(current):
                raise KeyError(key)
            if part not in current:
                raise KeyError(key)
            current = current[part]
        return current

    async def _commit_settings(self, patch: dict[str, object]) -> SettingsCommitResult:
        # Read, merge, validate and write under the same lock. Callers pass
        # intent, never a snapshot assembled before another writer commits.
        async with self._commit_lock:
            base = await self._validated_settings_dump_async()
            try:
                merged = merge_settings(base, patch)
                clear_changed_connection_secrets(base, merged, patch)
                next_settings = validate_persisted_settings(merged).model_dump()
                runtime_updates = self._validated_runtime_updates(patch)
            except ValidationError as exc:
                raise HTTPException(status_code=422, detail=validation_errors_to_detail(exc)) from exc
            # Capture this transaction's public snapshot before releasing the
            # commit lock; a later GET could already observe another writer.
            normalized_settings = self._public_settings(next_settings)
            runtime_result = await self._commit_settings_locked(next_settings, runtime_updates)
            changed_sections = [section for section in next_settings if base.get(section) != next_settings[section]]
            if changed_sections:
                changes: list[str] = []
                for section in changed_sections:
                    before = base.get(section)
                    after = next_settings[section]
                    switches: list[str] = []
                    if isinstance(before, dict) and isinstance(after, dict):
                        for name, value in after.items():
                            if isinstance(value, bool) and before.get(name) != value:
                                switches.append(f"{name} 已{'启用' if value else '停用'}")
                    changes.append(f"{section}（{'、'.join(switches)}）" if switches else section)
                activity_logger.info("设置已保存 · %s", "、".join(changes))
            return {
                "runtime_applied": runtime_result["runtime_applied"],
                "runtime_changed": runtime_result["runtime_changed"],
                "normalized_settings": normalized_settings,
            }

    async def _commit_settings_locked(self, next_settings: dict[str, object], runtime_updates: dict[str, object]) -> RuntimeApplyResult:
        async with self._store_lock:
            previous_settings = await asyncio.to_thread(self._validated_settings_dump)
            # Persist the undo snapshot before the change it protects. A crash
            # between the two writes then leaves a redundant snapshot (a no-op
            # rollback) instead of an unprotected settings change that can no
            # longer be rolled back after a restart.
            await asyncio.to_thread(self._settings_history.append, previous_settings)
            try:
                await asyncio.to_thread(self._replace_and_save_settings, next_settings)
            except Exception:
                await asyncio.to_thread(self.settings_store.replace, previous_settings)
                await self._discard_pending_snapshot()
                raise
        effective_runtime_updates = changed_runtime_updates(previous_settings, runtime_updates)
        for section in runtime_updates:
            effective_runtime_updates.setdefault(section, {})
        previous_dynamic = deepcopy(self.dynamic_config.config)
        try:
            _ = await self.dynamic_config.update_batch(runtime_updates)
            runtime_result = await self._apply_runtime(effective_runtime_updates, committed_settings=next_settings)
        except Exception:
            async with self._store_lock:
                await asyncio.to_thread(self._replace_and_save_settings, previous_settings)
            self.dynamic_config.config = previous_dynamic
            await self._discard_pending_snapshot()
            raise
        return runtime_result

    async def _discard_pending_snapshot(self) -> None:
        """Drop the snapshot appended for a commit that did not take effect."""
        try:
            await asyncio.to_thread(self._settings_history.pop, 1)
        except Exception as exc:  # noqa: BLE001 - must not mask the original failure
            logger.warning("Could not discard pending settings snapshot: %s", exc)

    async def set_setting(self, key: str, value: object) -> SettingsSaveResponse:
        if key.rsplit(".", 1)[-1] in SECRET_FIELD_NAMES and (value == SETTINGS_SECRET_MASK or value == ""):
            async with self._commit_lock:
                return SettingsSaveResponse(
                    key=key,
                    value=SETTINGS_SECRET_MASK,
                    status="unchanged",
                    runtime_applied=[],
                    runtime_changed=[],
                    runtime_reload=await self.get_runtime_reload_status(),
                    normalized_settings=await self.get_all_settings(),
                )
        normalized = cast(dict[str, object], drop_secret_placeholders(self._normalize_set_payload(key, value)))
        runtime_result = await self._commit_settings(normalized)
        return SettingsSaveResponse(
            key=key,
            value=redact_sensitive_config_value(value, key),
            status="updated",
            runtime_applied=runtime_result["runtime_applied"],
            runtime_changed=runtime_result["runtime_changed"],
            runtime_reload=await self.get_runtime_reload_status(),
            normalized_settings=runtime_result["normalized_settings"],
        )

    async def update_settings(self, updates: dict[str, object]) -> SettingsSaveResponse:
        normalized_updates = cast(dict[str, object], drop_secret_placeholders(updates))
        runtime_result = await self._commit_settings(normalized_updates)
        return SettingsSaveResponse(
            updated=len(updates),
            status="success",
            runtime_applied=runtime_result["runtime_applied"],
            runtime_changed=runtime_result["runtime_changed"],
            runtime_reload=await self.get_runtime_reload_status(),
            normalized_settings=runtime_result["normalized_settings"],
        )

    async def delete_setting(self, key: str) -> SettingsMutationResponse:
        defaults = PersistedSettingsSchema().model_dump()
        try:
            value = self._value_for_key(defaults, key)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"Setting {key} not found or cannot be reset") from exc

        if key.rsplit(".", 1)[-1] in SECRET_FIELD_NAMES:
            value = ""
        normalized = self._normalize_set_payload(key, value)
        runtime_result = await self._commit_settings(normalized)
        return SettingsMutationResponse(
            key=key,
            value=redact_sensitive_config_value(value, key),
            status="reset",
            runtime_applied=runtime_result["runtime_applied"],
            runtime_changed=runtime_result["runtime_changed"],
            runtime_reload=await self.get_runtime_reload_status(),
        )

    async def rollback_changes(self, steps: int = 1) -> SettingsRollbackResponse:
        if steps <= 0:
            raise HTTPException(status_code=400, detail="Rollback steps must be positive")
        # Serialize rollback against settings commits and history clear.
        async with self._commit_lock:
            return await self._rollback_changes_locked(steps)

    async def _rollback_changes_locked(self, steps: int) -> SettingsRollbackResponse:
        try:
            history_length = await asyncio.to_thread(len, self._settings_history)
        except SettingsHistoryStoreCorrupt as exc:
            raise HTTPException(status_code=503, detail="settings_history_store_corrupt") from exc
        if steps <= history_length:
            previous_settings = cast(dict[str, object], await self._run_store_call(self.settings_store.get_all))
            snapshot = await asyncio.to_thread(self._settings_history.peek, steps)
            if snapshot is None:
                raise HTTPException(status_code=400, detail=f"Cannot rollback {steps} steps")
            target = cast(
                dict[str, object],
                preserve_current_secrets(snapshot, previous_settings),
            )
            clear_changed_connection_secrets(previous_settings, target, {})
            previous_dynamic = deepcopy(self.dynamic_config.config)
            try:
                runtime_updates = self._validated_runtime_updates(target)
                await self._run_store_call(lambda: self._replace_and_save_settings(target))
                self.dynamic_config.config = deepcopy(runtime_updates)
                _ = await self._apply_runtime(runtime_updates)
                # Drop the applied snapshot(s) only after the rollback commits,
                # so a failed write keeps the history intact.
                await asyncio.to_thread(self._settings_history.pop, steps)
                return SettingsRollbackResponse(steps=steps, status="rolled_back")
            except Exception:
                await self._run_store_call(lambda: self._replace_and_save_settings(previous_settings))
                self.dynamic_config.config = previous_dynamic
                raise
        if self.dynamic_config.rollback(steps):
            current_settings = cast(dict[str, object], await self._run_store_call(self.settings_store.get_all))
            rolled_back = cast(
                dict[str, object],
                preserve_current_secrets(self.dynamic_config.get_all(), current_settings),
            )
            next_settings = validate_persisted_settings(rolled_back).model_dump()
            clear_changed_connection_secrets(current_settings, next_settings, {})
            previous_dynamic = deepcopy(self.dynamic_config.config)
            try:
                await self._run_store_call(lambda: self._replace_and_save_settings(next_settings))
                runtime_updates = self._validated_runtime_updates(next_settings)
                await self._apply_runtime(runtime_updates)
            except Exception:
                await self._run_store_call(lambda: self._replace_and_save_settings(current_settings))
                self.dynamic_config.config = previous_dynamic
                raise
            return SettingsRollbackResponse(steps=steps, status="rolled_back")
        raise HTTPException(status_code=400, detail=f"Cannot rollback {steps} steps")

    async def clear_history(self) -> SettingsMutationResponse:
        async with self._commit_lock:
            self.dynamic_config.clear_history()
            await asyncio.to_thread(self._settings_history.clear)
        return SettingsMutationResponse(status="history_cleared")
