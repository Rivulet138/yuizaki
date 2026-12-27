"""Settings API endpoints - REST API for configuration management."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import socket
from collections.abc import Awaitable, Callable
from copy import deepcopy
from ipaddress import ip_address
from typing import Annotated, Protocol, TypedDict, TypeGuard, cast
from urllib.parse import urljoin, urlsplit

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Request
from pydantic import ValidationError

from ..llm.client import fetch_available_models, redact_error_text
from ..llm.providers import (
    LlmCredentialError,
    normalize_llm_base_url,
    normalize_llm_provider,
)
from ..tts.capabilities import resolve_tts_provider_capabilities
from .backend_api_auth import verify_backend_api_authorization
from .dynamic_config import redact_sensitive_config_value
from .runtime_config import RuntimeConfig
from .service_discovery import (
    discover_genie_tts_characters,
    discover_local_runtime_candidates,
)
from .settings_history_store import SettingsHistoryStore, SettingsHistoryStoreCorrupt
from .settings_models import (
    RuntimeReloadRetryRequest,
    RuntimeReloadSection,
    RuntimeReloadStatusResponse,
    SettingsHistoryResponse,
    SettingsMetadataResponse,
    SettingsMutationResponse,
    SettingsRollbackResponse,
    SettingValueResponse,
)
from .settings_schema import (
    PersistedSettingsSchema,
    merge_settings,
    validate_persisted_settings,
    validate_runtime_patch,
    validation_errors_to_detail,
)
from .settings_store import SETTINGS_SECRET_MASK

logger = logging.getLogger(__name__)
activity_logger = logging.getLogger("yuizaki.activity")


def _safe_probe_url(value: str, *, allow_loopback: bool = False) -> str:
    parsed = urlsplit(value if "://" in value else f"http://{value}")
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("SVC Base URL must be an HTTP(S) URL")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError("SVC Base URL has an invalid port") from exc
    if port is not None and not 1 <= port <= 65535:
        raise ValueError("SVC Base URL has an invalid port")
    host = parsed.hostname.rstrip(".")
    try:
        addresses = {ip_address(host)}
    except ValueError:
        try:
            addresses = {ip_address(item[4][0]) for item in socket.getaddrinfo(host, port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)}
        except OSError as exc:
            raise ValueError("SVC Base URL host could not be resolved") from exc
    # Local development services are legitimate, but every resolved address
    # must be loopback when the hostname itself is local.
    local_hostname = host in {"localhost", "localhost.localdomain"}
    if local_hostname:
        if not addresses or not all(address.is_loopback for address in addresses):
            raise ValueError("SVC Base URL localhost resolution is unsafe")
    elif allow_loopback and addresses and all(address.is_loopback for address in addresses):
        pass
    elif any(not address.is_global for address in addresses):
        raise ValueError("SVC Base URL must not target a private or local address")
    normalized = parsed._replace(fragment="").geturl()
    return normalized


router = APIRouter(prefix="/api/settings", tags=["settings"])
_settings_api: SettingsAPI | None = None
_RUNTIME_SETTING_SECTIONS = {"llm", "tts", "asr", "svc", "summary", "memory"}
_RUNTIME_RELOAD_FIELDS: dict[str, set[str]] = {
    "llm": {
        "provider", "base_url", "api_key", "model", "timeout",
        "profile_id", "profiles", "fallback_profile_ids", "request_max_retries",
        "vision_enabled", "vision_provider", "vision_base_url", "vision_api_key", "vision_model", "vision_timeout",
    },
    "tts": {
        "provider", "base_url", "api_key", "model", "voice", "timeout", "response_format", "pcm_sample_rate",
        "genie_character", "genie_model_dir", "lang", "ref_audio", "ref_text",
        "device", "quality", "split", "mode", "save_mode",
    },
    "asr": {
        "provider",
        "base_url",
        "api_key",
        "timeout",
        "sensevoice_model",
        "sensevoice_device",
        "sherpa_model_path",
        "sherpa_tokens_path",
        "sherpa_num_threads",
        "sherpa_provider",
        "language",
        "vad_threshold",
        "vad_min_silence_ms",
        "asr_partial_every",
    },
    "svc": {"provider", "base_url", "speaker_id", "pitch", "timeout"},
    "memory": {
        "backend",
        "sqlite_path",
        "qdrant_url",
        "qdrant_api_key",
        "qdrant_collection",
        "qdrant_timeout",
        "qdrant_auto_start",
        "qdrant_docker_image",
        "qdrant_docker_container",
        "qdrant_docker_volume",
        "embedding_model",
        "reranker_enabled",
        "reranker_model",
        "reranker_candidate_count",
    },
    "summary": {
        "trigger_messages",
        "keep_recent_messages",
        "item_max_chars",
        "rewrite_interval_messages",
        "quality_scorer_mode",
        "quality_score_cooldown_seconds",
        "quality_score_budget_per_hour",
    },
}

_SECRET_FIELD_NAMES = {"api_key", "vision_api_key", "qdrant_api_key"}


def _mask_sensitive_settings(value: object) -> object:
    if isinstance(value, list):
        return [_mask_sensitive_settings(item) for item in value]
    if not isinstance(value, dict):
        return deepcopy(value)
    return {
        key: SETTINGS_SECRET_MASK if key in _SECRET_FIELD_NAMES and bool(child) else _mask_sensitive_settings(child)
        for key, child in value.items()
    }


def _drop_secret_placeholders(value: object) -> object:
    if isinstance(value, list):
        return [_drop_secret_placeholders(item) for item in value]
    if not isinstance(value, dict):
        return deepcopy(value)
    result: dict[str, object] = {}
    for key, child in value.items():
        # Secret values are owned by the Electron credential vault. A masked or
        # empty value in a regular settings patch means "leave it unchanged";
        # clearing is an explicit DELETE /api/settings/{key} operation.
        if key in _SECRET_FIELD_NAMES and (child == SETTINGS_SECRET_MASK or child == ""):
            continue
        cleaned = _drop_secret_placeholders(child)
        if isinstance(child, dict) and isinstance(cleaned, dict) and not cleaned:
            continue
        result[key] = cleaned
    return result


def _preserve_current_secrets(target: object, current: object) -> object:
    if not isinstance(target, dict) or not isinstance(current, dict):
        return deepcopy(target)
    result = deepcopy(target)
    for key, current_child in current.items():
        if key in _SECRET_FIELD_NAMES:
            result[key] = deepcopy(current_child)
            continue
        target_child = result.get(key)
        if isinstance(target_child, dict) and isinstance(current_child, dict):
            result[key] = _preserve_current_secrets(target_child, current_child)
    return result


def _changed_runtime_updates(
    current_settings: dict[str, object],
    runtime_updates: dict[str, object],
) -> dict[str, object]:
    """Keep only runtime fields whose validated persisted value actually changed."""
    changed: dict[str, object] = {}
    missing = object()
    for section, section_updates in runtime_updates.items():
        current_section = current_settings.get(section)
        if not isinstance(section_updates, dict) or not isinstance(current_section, dict):
            if current_section != section_updates:
                changed[section] = deepcopy(section_updates)
            continue
        changed_fields = {
            key: deepcopy(value)
            for key, value in section_updates.items()
            if current_section.get(key, missing) != value
            # An explicit clear must reach runtime even if the store is empty.
            or (key in _SECRET_FIELD_NAMES and value == "")
        }
        if section == "llm":
            # A connection switch must retain an explicitly supplied key even
            # when its value happens to match the previous connection's key.
            for provider, base_url, credential in (
                ("provider", "base_url", "api_key"),
                ("vision_provider", "vision_base_url", "vision_api_key"),
            ):
                if (provider in changed_fields or base_url in changed_fields) and credential in section_updates:
                    changed_fields[credential] = deepcopy(section_updates[credential])
        if changed_fields:
            changed[section] = changed_fields
    return changed


def _clear_changed_connection_secrets(
    current: dict[str, object],
    candidate: dict[str, object],
    patch: dict[str, object],
) -> None:
    """Drop credentials when a provider connection changes without a new key."""
    llm_current = current.get("llm")
    llm_candidate = candidate.get("llm")
    llm_patch = patch.get("llm", {})
    if not isinstance(llm_current, dict) or not isinstance(llm_candidate, dict) or not isinstance(llm_patch, dict):
        return

    if llm_candidate.get("profile_id", "") != llm_current.get("profile_id", "") and "api_key" not in llm_patch:
        profiles = llm_candidate.get("profiles", {})
        profile = profiles.get(llm_candidate.get("profile_id"), {}) if isinstance(profiles, dict) else {}
        llm_candidate["api_key"] = str(profile.get("api_key") or "") if isinstance(profile, dict) else ""
        llm_patch["api_key"] = llm_candidate["api_key"]

    def changed(provider_key: str, base_key: str, credential_key: str) -> bool:
        old_provider = normalize_llm_provider(llm_current.get(provider_key, "custom"), str(llm_current.get(base_key, "")))
        new_provider = normalize_llm_provider(llm_candidate.get(provider_key, old_provider), str(llm_candidate.get(base_key, "")))
        old_base = normalize_llm_base_url(str(llm_current.get(base_key, "")), old_provider)
        new_base = normalize_llm_base_url(str(llm_candidate.get(base_key, "")), new_provider)
        return (old_provider, old_base) != (new_provider, new_base) and credential_key not in llm_patch

    for provider_key, base_key, credential_key in (
        ("provider", "base_url", "api_key"),
        ("vision_provider", "vision_base_url", "vision_api_key"),
    ):
        if changed(provider_key, base_key, credential_key):
            llm_candidate[credential_key] = ""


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


class TestableClientProtocol(Protocol):
    async def test_connection(self) -> dict[str, object]: ...


ReloadRuntimeServices = Callable[[set[str]], Awaitable[None]]
ClientProvider = Callable[[], TestableClientProtocol | None]
RuntimeApplyResult = dict[str, list[str]]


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


def get_settings_api() -> SettingsAPI:
    if _settings_api is None:
        raise HTTPException(status_code=503, detail="Settings API not initialized")
    return _settings_api


class SettingsAPI:
    """Settings API handler."""

    def __init__(
        self,
        settings_store: SettingsStoreProtocol,
        dynamic_config: DynamicConfigProtocol,
        config: object | None = None,
        reload_runtime_services: ReloadRuntimeServices | None = None,
        llm_client_provider: ClientProvider | None = None,
        tts_client_provider: ClientProvider | None = None,
        settings_history_store: SettingsHistoryStore | None = None,
    ):
        self.settings_store: SettingsStoreProtocol = settings_store
        self.dynamic_config: DynamicConfigProtocol = dynamic_config
        self.config: object | None = config
        self.reload_runtime_services: ReloadRuntimeServices | None = reload_runtime_services
        self.llm_client_provider: ClientProvider | None = llm_client_provider
        self.tts_client_provider: ClientProvider | None = tts_client_provider
        # Snapshots survive restarts so rollback keeps working after a reload.
        self._settings_history = (
            settings_history_store if settings_history_store is not None else SettingsHistoryStore()
        )
        self._pending_runtime_reload: set[str] = set()
        self._pending_runtime_updates: dict[str, object] = {}
        self._runtime_reload_task: asyncio.Task[None] | None = None
        self._store_lock = asyncio.Lock()
        self._commit_lock = asyncio.Lock()
        # The reload callback consumes the shared runtime config. Keep its
        # target stable across awaits without blocking status queries.
        self._runtime_lock = asyncio.Lock()
        self._reload_revision = 0
        self._reload_status: dict[str, RuntimeReloadSection] = {}

    def _validated_settings_dump(self) -> dict[str, object]:
        return validate_persisted_settings(self.settings_store.get_all()).model_dump()

    async def _run_store_call(self, callback: Callable[[], object]) -> object:
        async with self._store_lock:
            return await asyncio.to_thread(callback)

    async def _validated_settings_dump_async(self) -> dict[str, object]:
        return cast(dict[str, object], await self._run_store_call(self._validated_settings_dump))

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

    def _runtime_payload(self, payload: dict[str, object]) -> dict[str, object]:
        return {key: value for key, value in payload.items() if key in _RUNTIME_SETTING_SECTIONS}

    def _validated_runtime_updates(self, payload: dict[str, object]) -> dict[str, object]:
        runtime_payload = self._runtime_payload(payload)
        if not runtime_payload:
            return {}
        return validate_runtime_patch(runtime_payload).model_dump(exclude_none=True, exclude_unset=True)

    def _runtime_reload_sections(self, runtime_updates: dict[str, object], changed: set[str]) -> set[str]:
        sections: set[str] = set()
        for section in changed:
            section_updates = runtime_updates.get(section)
            reload_fields = _RUNTIME_RELOAD_FIELDS.get(section)
            if reload_fields is None:
                sections.add(section)
                continue
            if isinstance(section_updates, dict):
                if reload_fields.intersection(section_updates):
                    sections.add(section)
            else:
                sections.add(section)
        return sections

    def _schedule_runtime_reload(
        self, changed: set[str], *, new_target: bool = True, reload_required: bool = True,
    ) -> None:
        if not changed:
            return
        if new_target:
            self._reload_revision += 1
        for section in changed:
            previous = self._reload_status.get(section)
            self._reload_status[section] = RuntimeReloadSection(
                state="pending" if self.reload_runtime_services is not None or not reload_required else "unavailable",
                target_revision=previous.target_revision if not new_target and previous is not None else self._reload_revision,
                applied_revision=previous.applied_revision if previous else None,
            )
        if reload_required:
            self._pending_runtime_reload.update(changed)
        if self.reload_runtime_services is None and not self._pending_runtime_updates:
            return
        if self._runtime_reload_task is None or self._runtime_reload_task.done():
            self._runtime_reload_task = asyncio.create_task(self._run_runtime_reload_queue())

    async def get_runtime_reload_status(self) -> RuntimeReloadStatusResponse:
        return RuntimeReloadStatusResponse(sections=deepcopy(self._reload_status))

    async def retry_runtime_reload(self, targets: dict[str, int]) -> RuntimeReloadStatusResponse:
        async with self._commit_lock:
            for section, revision in targets.items():
                status = self._reload_status.get(section)
                if status is None or status.target_revision != revision:
                    raise HTTPException(status_code=409, detail="runtime_reload_target_changed")
            if self.reload_runtime_services is None:
                raise HTTPException(status_code=503, detail="runtime_reload_unavailable")
            retry = {section for section in targets if self._reload_status[section].state in {"failed", "unavailable"}}
            self._schedule_runtime_reload(retry, new_target=False)
            return await self.get_runtime_reload_status()

    async def _run_runtime_reload_queue(self) -> None:
        from .runtime_config import apply_runtime_config

        try:
            while self._pending_runtime_reload or self._pending_runtime_updates:
                async with self._runtime_lock:
                    reload_sections = set(self._pending_runtime_reload)
                    self._pending_runtime_reload.clear()
                    updates = self._pending_runtime_updates
                    self._pending_runtime_updates = {}
                    changed = reload_sections | updates.keys()
                    # Saves can supersede these targets while the callback is
                    # suspended. Never attribute its outcome to a newer target.
                    revisions = {section: self._reload_status[section].target_revision for section in changed}
                    for section in changed:
                        self._reload_status[section].state = "applying"
                        self._reload_status[section].error = None
                    config_applied = False
                    try:
                        if updates and self.config is not None:
                            apply_runtime_config(cast(RuntimeConfig, self.config), updates, clear_empty_credentials=True)
                        config_applied = True
                        for section in changed - reload_sections:
                            status = self._reload_status[section]
                            status.state = "applied"
                            status.applied_revision = revisions[section]
                            status.error = None
                        if not reload_sections:
                            continue
                        reload_runtime_services = self.reload_runtime_services
                        if reload_runtime_services is None:
                            for section in reload_sections:
                                self._reload_status[section].state = "unavailable"
                            continue
                        await reload_runtime_services(reload_sections)
                    except asyncio.CancelledError:
                        # Cancellation stops the queue as well as this callback.
                        # Leave queued intents retryable rather than pending forever.
                        for section in changed | self._pending_runtime_reload | self._pending_runtime_updates.keys():
                            status = self._reload_status[section]
                            if status.target_revision == revisions.get(section) or section in self._pending_runtime_reload or section in self._pending_runtime_updates:
                                status.state = "failed"
                                status.error = "runtime_reload_cancelled"
                        raise
                    except Exception:  # noqa: BLE001 - isolate asynchronous provider failures
                        failed = reload_sections if config_applied else changed
                        for section in failed:
                            status = self._reload_status[section]
                            if status.target_revision == revisions[section]:
                                status.state = "failed"
                                status.error = "runtime_reload_failed"
                        logger.warning("Settings runtime reload failed for sections: %s", sorted(failed))
                        if not config_applied:
                            # Keep the committed snapshot for an explicit retry;
                            # do not spin on a synchronous config-application error.
                            self._pending_runtime_updates = {**updates, **self._pending_runtime_updates}
                            self._pending_runtime_reload.update(reload_sections)
                            break
                    else:
                        for section in reload_sections:
                            status = self._reload_status[section]
                            status.applied_revision = revisions[section]
                            if status.target_revision == revisions[section]:
                                status.state = "applied"
                                status.error = None
        finally:
            self._runtime_reload_task = None

    async def wait_for_runtime_reload_idle(self) -> None:
        while self._runtime_reload_task is not None:
            await self._runtime_reload_task

    async def _apply_runtime(
        self, runtime_updates: dict[str, object], *, committed_settings: dict[str, object] | None = None,
    ) -> RuntimeApplyResult:
        if self.config is None:
            return {"runtime_applied": [], "runtime_changed": []}

        from .runtime_config import apply_runtime_config

        deferred = self._runtime_lock.locked() or bool(self._pending_runtime_updates)
        if deferred:
            # Calculate the same changed sections without mutating the config
            # that an in-flight provider callback is still reading.
            changed = apply_runtime_config(
                cast(RuntimeConfig, deepcopy(self.config)), runtime_updates, clear_empty_credentials=True,
            )
            snapshot = committed_settings if committed_settings is not None else runtime_updates
            # An update of an already queued section supersedes that intent,
            # even when it restores the config currently being reloaded (A->B->A).
            changed.update(
                section for section, values in runtime_updates.items()
                if values and section in self._pending_runtime_updates
            )
            # Replace whole committed sections, not partial patches: otherwise
            # a queued connection switch could inherit the previous key.
            pending = self._validated_runtime_updates({section: snapshot[section] for section in changed})
            self._pending_runtime_updates.update(pending)
        else:
            async with self._runtime_lock:
                changed = apply_runtime_config(
                    cast(RuntimeConfig, self.config), runtime_updates, clear_empty_credentials=True,
                )
        reload_sections = self._runtime_reload_sections(runtime_updates, changed)
        # A changed field supersedes a failed/pending target, including
        # fields normally applied without reconstructing the service.
        reload_sections.update(
            section for section in changed
            if section in self._reload_status and self._reload_status[section].state != "applied"
        )
        self._schedule_runtime_reload(reload_sections)
        if deferred:
            self._schedule_runtime_reload(changed - reload_sections, reload_required=False)
        # Saving the same failed configuration is an explicit retry, even
        # when neither persisted nor in-memory values change this time.
        retry = {
            section for section in runtime_updates
            if section not in reload_sections and section in self._reload_status
            and self._reload_status[section].state in {"failed", "unavailable"}
        }
        self._schedule_runtime_reload(retry, new_target=False)
        return {
            "runtime_applied": [] if deferred else sorted(changed - reload_sections - retry),
            "runtime_changed": sorted(changed | retry),
        }

    def _apply_persisted_runtime_config(self) -> None:
        if self.config is None:
            return

        from .runtime_config import apply_runtime_config

        runtime_updates = self._validated_runtime_updates(self._validated_settings_dump())
        if runtime_updates:
            apply_runtime_config(cast(RuntimeConfig, self.config), runtime_updates)

    async def _commit_settings(self, patch: dict[str, object]) -> SettingsCommitResult:
        # Read, merge, validate and write under the same lock. Callers pass
        # intent, never a snapshot assembled before another writer commits.
        async with self._commit_lock:
            base = await self._validated_settings_dump_async()
            try:
                merged = merge_settings(base, patch)
                _clear_changed_connection_secrets(base, merged, patch)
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
        effective_runtime_updates = _changed_runtime_updates(previous_settings, runtime_updates)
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

    def set_client_providers(self, llm_provider: ClientProvider, tts_provider: ClientProvider) -> None:
        self.llm_client_provider = llm_provider
        self.tts_client_provider = tts_provider

    async def reload_provider_credentials(self, credentials: dict[str, str]) -> int:
        """Apply vault credentials and synchronously refresh affected clients.

        The vault sync endpoint is used by an external Electron supervisor, so
        returning before the LLM/TTS clients are rebuilt would report a false
        ready state. Secrets remain memory-only; this method never saves the
        settings JSON file.
        """
        async with self._commit_lock:
            return await self._reload_provider_credentials_locked(credentials)

    async def _reload_provider_credentials_locked(self, credentials: dict[str, str]) -> int:
        async with self._runtime_lock:
            changed = await self._run_store_call(
                lambda: self.settings_store.reload_provider_credentials(credentials)
            )
            if not changed:
                return 0
            settings = await self._validated_settings_dump_async()
            runtime_updates = self._validated_runtime_updates(settings)
            try:
                await self.dynamic_config.update_batch(runtime_updates)
                if self.config is not None:
                    from .runtime_config import apply_runtime_config

                    changed_sections = apply_runtime_config(
                        cast(RuntimeConfig, self.config), runtime_updates, clear_empty_credentials=True,
                    )
                else:
                    changed_sections = {
                        str(field).split(".", 1)[0]
                        for field in credentials
                        if isinstance(field, str) and "." in field
                    }
                # The full current store (including vault credentials) is now
                # applied. Do not replay older queued snapshots over its keys.
                self._pending_runtime_updates.clear()
                sections = self._runtime_reload_sections(runtime_updates, changed_sections)
                self._schedule_runtime_reload(sections)
            except Exception as exc:
                logger.error("Provider credential runtime reload failed: %s", type(exc).__name__)
                raise RuntimeError("provider credential runtime reload failed") from exc
        await self.wait_for_runtime_reload_idle()
        if any(self._reload_status[section].state == "failed" for section in sections):
            raise RuntimeError("provider credential runtime reload failed")
        if isinstance(changed, bool) or not isinstance(changed, (int, float, str)):
            return 0
        try:
            return int(changed)
        except (TypeError, ValueError, OverflowError):
            return 0

    def init_api(self) -> None:
        global _settings_api
        self._apply_persisted_runtime_config()
        _settings_api = self

    def _public_settings(self, settings: dict[str, object]) -> PersistedSettingsSchema:
        return PersistedSettingsSchema.model_validate(_mask_sensitive_settings(settings))

    async def get_all_settings(self) -> PersistedSettingsSchema:
        settings = await self._validated_settings_dump_async()
        return self._public_settings(settings)

    async def get_setting(self, key: str) -> SettingValueResponse:
        value = await self._run_store_call(lambda: self.settings_store.get(key))
        if value is None:
            raise HTTPException(status_code=404, detail=f"Setting {key} not found")
        return SettingValueResponse(key=key, value=redact_sensitive_config_value(value, key))

    async def set_setting(self, key: str, value: object) -> SettingsSaveResponse:
        if key.rsplit(".", 1)[-1] in _SECRET_FIELD_NAMES and (value == SETTINGS_SECRET_MASK or value == ""):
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
        normalized = cast(dict[str, object], _drop_secret_placeholders(self._normalize_set_payload(key, value)))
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
        normalized_updates = cast(dict[str, object], _drop_secret_placeholders(updates))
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

        if key.rsplit(".", 1)[-1] in _SECRET_FIELD_NAMES:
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

    async def get_metadata(self) -> SettingsMetadataResponse:
        metadata = await self._run_store_call(self.settings_store.get_metadata)
        return SettingsMetadataResponse.model_validate(metadata)

    async def get_change_history(self, key: str | None = None, limit: int = 10) -> SettingsHistoryResponse:
        history = self.dynamic_config.get_history(key, limit)
        return SettingsHistoryResponse.model_validate({"history": history, "count": len(history)})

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
                _preserve_current_secrets(snapshot, previous_settings),
            )
            _clear_changed_connection_secrets(previous_settings, target, {})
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
                _preserve_current_secrets(self.dynamic_config.get_all(), current_settings),
            )
            next_settings = validate_persisted_settings(rolled_back).model_dump()
            _clear_changed_connection_secrets(current_settings, next_settings, {})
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

    async def test_llm_connection(self) -> dict[str, object]:
        llm_client = self.llm_client_provider() if self.llm_client_provider is not None else None
        if not llm_client:
            return {"ok": False, "message": "LLM client not initialized"}
        return await llm_client.test_connection()

    async def get_llm_status(self) -> dict[str, object]:
        llm_client = self.llm_client_provider() if self.llm_client_provider is not None else None
        if not llm_client:
            return {
                "available": False,
                "preconnect_running": False,
                "message": "LLM client not initialized",
                "last_preconnect_error": "LLM client not initialized",
            }
        snapshot_provider = getattr(llm_client, "status_snapshot", None)
        if callable(snapshot_provider):
            try:
                snapshot = snapshot_provider()
            except Exception as exc:
                return {
                    "available": False,
                    "preconnect_running": False,
                    "message": f"LLM status error: {exc}",
                    "last_preconnect_error": f"LLM status error: {exc}",
                }
            if isinstance(snapshot, dict):
                return cast(dict[str, object], snapshot)
        return {
            "available": True,
            "preconnect_running": False,
            "message": "LLM preconnect status unavailable",
            "last_preconnect_error": None,
        }

    async def list_llm_models(self, request: dict[str, object]) -> dict[str, object]:
        settings = await self._validated_settings_dump_async()
        llm_settings = cast(dict[str, object], settings.get("llm", {}))
        raw_base_url = str(request.get("base_url") if request.get("base_url") is not None else llm_settings.get("base_url", ""))
        provider = normalize_llm_provider(request.get("provider") if request.get("provider") is not None else llm_settings.get("provider", ""), raw_base_url)
        base_url = normalize_llm_base_url(raw_base_url, provider)
        requested_api_key = request.get("api_key")
        current_provider = normalize_llm_provider(llm_settings.get("provider", ""), str(llm_settings.get("base_url", "")))
        current_base_url = normalize_llm_base_url(str(llm_settings.get("base_url", "")), current_provider)
        same_connection = (provider, base_url) == (current_provider, current_base_url)
        api_key = str(
            llm_settings.get("api_key", "")
            if requested_api_key in {None, SETTINGS_SECRET_MASK, ""} and same_connection
            else ""
            if requested_api_key in {None, SETTINGS_SECRET_MASK, ""}
            else requested_api_key
        )
        timeout_value = request.get("timeout") if request.get("timeout") is not None else llm_settings.get("timeout", 30.0)

        if not base_url:
            return {"ok": False, "models": [], "message": "LLM Base URL is required"}

        try:
            timeout = float(str(timeout_value))
        except (TypeError, ValueError):
            timeout = 30.0

        try:
            models = await fetch_available_models(base_url, api_key, timeout, provider)
        except LlmCredentialError as exc:
            return {"ok": False, "models": [], "message": redact_error_text(str(exc), secrets=[api_key])}
        except UnicodeError:
            # A non-ASCII credential or endpoint can never be encoded into an
            # HTTP request; report it as a configuration problem instead of
            # surfacing the raw codec failure.
            return {
                "ok": False,
                "models": [],
                "message": "LLM request failed: the configured LLM API key or Base URL cannot be encoded for HTTP; please re-enter the LLM API key",
            }
        except ValueError as exc:
            return {"ok": False, "models": [], "message": redact_error_text(str(exc), secrets=[api_key])}
        except httpx.HTTPStatusError as exc:
            body_text = redact_error_text(exc.response.text, limit=200, secrets=[api_key])
            return {
                "ok": False,
                "models": [],
                "message": f"LLM API {exc.response.status_code}: {body_text}",
            }
        except httpx.RequestError as exc:
            detail = redact_error_text(str(exc), secrets=[api_key]).strip()
            if isinstance(exc, httpx.TimeoutException):
                message = "获取模型列表超时，请检查服务地址和网络连接"
            elif isinstance(exc, httpx.ConnectError):
                message = "无法连接模型服务，请检查服务地址、域名解析和网络连接"
            else:
                message = f"获取模型列表失败（{type(exc).__name__}）"
            if detail:
                message = f"{message}：{detail}"
            return {"ok": False, "models": [], "message": message}

        return {
            "ok": True,
            "models": models,
            "count": len(models),
            "message": "Models loaded" if models else "No models returned by upstream",
        }

    async def test_tts_connection(self) -> dict[str, object]:
        tts_client = self.tts_client_provider() if self.tts_client_provider is not None else None
        if not tts_client:
            return {"ok": False, "message": "TTS client not initialized"}
        return await tts_client.test_connection()

    async def test_svc_connection(self) -> dict[str, object]:
        settings = await self._validated_settings_dump_async()
        svc_settings = cast(dict[str, object], settings.get("svc", {}))
        provider = str(svc_settings.get("provider", "")).strip().lower() or "soulx-service"

        def result(ready: bool = False, *, reachable: bool = False, **details: object) -> dict[str, object]:
            return {"ok": ready, "ready": ready, "reachable": reachable, **details}

        if provider in {"disabled", "none", "off"}:
            return result(message="SVC is disabled")
        if provider != "soulx-service":
            return result(message=f"Unsupported SVC provider: {provider}")

        base_url = str(svc_settings.get("base_url", "")).strip().rstrip("/")
        if not base_url:
            return result(message="SVC Base URL is required")
        # Only the configured SoulX loopback literal gets the local-service
        # exception. Private DNS targets and redirects to other origins do not.
        try:
            parsed = urlsplit(base_url if "://" in base_url else f"http://{base_url}")
            allow_loopback = parsed.hostname in {"127.0.0.1", "::1"}
            base_url = _safe_probe_url(base_url, allow_loopback=allow_loopback)
        except ValueError as exc:
            return result(message=str(exc))
        origin = urlsplit(base_url)
        health_url = origin._replace(path=origin.path.rstrip("/").removesuffix("/convert") + "/health").geturl()

        try:
            raw_timeout = svc_settings.get("timeout", 120)
            configured_timeout = float(raw_timeout) if isinstance(raw_timeout, (int, float, str)) and not isinstance(raw_timeout, bool) else 120.0
        except (TypeError, ValueError):
            configured_timeout = 120.0
        probe_timeout = max(1.0, min(configured_timeout, 10.0))
        reachable = False
        try:
            async with httpx.AsyncClient(timeout=probe_timeout, follow_redirects=False) as client:
                response = await client.get(health_url)
                reachable = True
                for _ in range(3):
                    if response.status_code not in {301, 302, 303, 307, 308}:
                        break
                    location = response.headers.get("location")
                    if not location:
                        break
                    next_url = urljoin(str(response.url), location)
                    target = urlsplit(next_url)
                    same_origin = (target.scheme, target.hostname, target.port) == (origin.scheme, origin.hostname, origin.port)
                    next_url = _safe_probe_url(next_url, allow_loopback=allow_loopback and same_origin)
                    response = await client.get(next_url)
        except (httpx.RequestError, ValueError) as exc:
            return result(reachable=reachable, message=f"SVC health probe failed: {exc}")

        if not 200 <= response.status_code < 300:
            return result(
                reachable=True,
                status_code=response.status_code,
                message=f"SVC health endpoint returned HTTP {response.status_code}",
            )
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if not isinstance(payload, dict) or payload.get("provider") != provider or not isinstance(payload.get("ok"), bool):
            return result(reachable=True, status_code=response.status_code, message="SVC health response has an invalid schema")
        ready = payload["ok"] is True and payload.get("ready", True) is True
        return result(
            ready,
            reachable=True,
            status_code=response.status_code,
            message="SVC service ready" if ready else "SVC service is not ready",
        )

    async def warmup_tts(self) -> dict[str, object]:
        tts_client = self.tts_client_provider() if self.tts_client_provider is not None else None
        if not tts_client:
            return {
                "ok": False,
                "queued": False,
                "message": "TTS client not initialized",
                "runtime": await self.get_tts_status(),
            }

        warmup = getattr(tts_client, "warmup", None)
        if not callable(warmup):
            return {
                "ok": False,
                "queued": False,
                "message": "TTS warmup is not supported by the active TTS client",
                "runtime": await self.get_tts_status(),
            }

        try:
            warmup_async = cast(Callable[..., Awaitable[bool]], warmup)
            queued = await warmup_async(background=True)
        except Exception as exc:
            return {
                "ok": False,
                "queued": False,
                "message": f"TTS warmup failed: {exc}",
                "runtime": await self.get_tts_status(),
            }

        runtime = await self.get_tts_status()
        return {
            "ok": bool(queued),
            "queued": bool(queued),
            "message": "TTS warmup queued" if queued else "TTS warmup was not queued",
            "runtime": runtime,
        }

    async def get_tts_status(self) -> dict[str, object]:
        tts_client = self.tts_client_provider() if self.tts_client_provider is not None else None
        if not tts_client:
            return {
                "provider": "genie-tts",
                "available": False,
                "loading": False,
                "warming_up": False,
                "warmup_running": False,
                "warmup_done": False,
                "message": "TTS client not initialized",
                "last_error": "TTS client not initialized",
                "capabilities": resolve_tts_provider_capabilities("genie-tts"),
            }
        snapshot_provider = getattr(tts_client, "status_snapshot", None)
        if callable(snapshot_provider):
            try:
                snapshot = snapshot_provider()
            except Exception as exc:
                return {
                    "provider": "genie-tts",
                    "available": False,
                    "loading": False,
                    "warming_up": False,
                    "warmup_running": False,
                    "warmup_done": False,
                    "message": f"TTS status error: {exc}",
                    "last_error": f"TTS status error: {exc}",
                    "capabilities": resolve_tts_provider_capabilities("genie-tts"),
                }
            if isinstance(snapshot, dict):
                return cast(dict[str, object], snapshot)
        return {
            "provider": "genie-tts",
            "available": True,
            "loading": False,
            "warming_up": False,
            "warmup_running": False,
            "warmup_done": False,
            "message": "TTS status unavailable",
            "last_error": None,
            "capabilities": resolve_tts_provider_capabilities("genie-tts"),
        }

    async def discover_local_services(self) -> dict[str, object]:
        return await discover_local_runtime_candidates()


SettingsAPIDependency = Annotated[SettingsAPI, Depends(get_settings_api)]
SettingBody = Annotated[object, Body(...)]


@router.get("/", response_model=PersistedSettingsSchema)
async def get_all_settings(api: SettingsAPIDependency):
    return await api.get_all_settings()


@router.get("/metadata", response_model=SettingsMetadataResponse)
async def get_metadata(api: SettingsAPIDependency):
    return await api.get_metadata()


@router.post("/credentials/reload")
async def reload_provider_credentials(request: Request, api: SettingsAPIDependency):
    """Hot reload vault credentials for an externally managed backend.

    This endpoint requires the backend token even for loopback callers. Values
    are validated by SettingsStore and remain in memory only; they are never
    persisted or logged.
    """
    backend_token = os.getenv("YUIZAKI_BACKEND_API_TOKEN", "").strip()
    allowed, message = verify_backend_api_authorization(
        request.headers.get("authorization"),
        backend_token,
        request.headers.get("x-yuizaki-backend-token"),
        client_host=None,
    )
    if not allowed:
        raise HTTPException(status_code=401, detail=message)
    try:
        payload = await request.json()
    except (ValueError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail="invalid JSON payload") from exc
    if not isinstance(payload, dict) or set(payload) != {"credentials"} or not isinstance(payload["credentials"], dict):
        raise HTTPException(status_code=400, detail="credentials object is required")
    credentials = payload["credentials"]
    try:
        changed = await api.reload_provider_credentials(credentials)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"ok": True, "changed": changed}


@router.get("/history", response_model=SettingsHistoryResponse)
async def get_history(api: SettingsAPIDependency, key: str | None = None, limit: int = 10):
    return await api.get_change_history(key, limit)


@router.delete("/history", response_model=SettingsMutationResponse)
async def clear_history(api: SettingsAPIDependency):
    return await api.clear_history()


@router.post("/test/llm")
async def test_llm_connection(api: SettingsAPIDependency):
    return await api.test_llm_connection()


@router.post("/llm/models")
async def list_llm_models(request: dict[str, object], api: SettingsAPIDependency):
    return await api.list_llm_models(request)


@router.get("/llm/status")
async def get_llm_status(api: SettingsAPIDependency):
    return await api.get_llm_status()


@router.post("/test/tts")
async def test_tts_connection(api: SettingsAPIDependency):
    return await api.test_tts_connection()


@router.post("/test/svc")
async def test_svc_connection(api: SettingsAPIDependency):
    return await api.test_svc_connection()


@router.get("/tts/status")
async def get_tts_status(api: SettingsAPIDependency):
    return await api.get_tts_status()


@router.get("/tts/characters")
async def get_tts_characters():
    return {"characters": discover_genie_tts_characters()}


@router.post("/tts/warmup")
async def warmup_tts(api: SettingsAPIDependency):
    return await api.warmup_tts()


@router.get("/local-discovery")
async def discover_local_services(api: SettingsAPIDependency):
    return await api.discover_local_services()


@router.post("/rollback", response_model=SettingsRollbackResponse)
async def rollback_changes(api: SettingsAPIDependency, steps: int = 1):
    return await api.rollback_changes(steps)


@router.get("/runtime/status", response_model=RuntimeReloadStatusResponse)
async def get_runtime_reload_status(api: SettingsAPIDependency):
    return await api.get_runtime_reload_status()


@router.post("/runtime/retry", response_model=RuntimeReloadStatusResponse)
async def retry_runtime_reload(request: RuntimeReloadRetryRequest, api: SettingsAPIDependency):
    return await api.retry_runtime_reload(request.targets)


@router.get("/{key}", response_model=SettingValueResponse)
async def get_setting(key: str, api: SettingsAPIDependency):
    return await api.get_setting(key)


@router.post("/{key}", response_model=SettingsSaveResponse)
async def set_setting(key: str, value: SettingBody, api: SettingsAPIDependency):
    return await api.set_setting(key, value)


@router.patch("/", response_model=SettingsSaveResponse)
async def update_settings(updates: dict[str, object], api: SettingsAPIDependency):
    return await api.update_settings(updates)


@router.delete("/{key}", response_model=SettingsMutationResponse)
async def delete_setting(key: str, api: SettingsAPIDependency):
    return await api.delete_setting(key)
