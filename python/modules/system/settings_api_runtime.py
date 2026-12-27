"""Apply committed settings to the runtime and track asynchronous service reloads."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from copy import deepcopy
from typing import cast

from fastapi import HTTPException

from .runtime_config import RuntimeConfig
from .settings_api_credentials import SECRET_FIELD_NAMES
from .settings_api_reads import SettingsAPIReads
from .settings_models import RuntimeReloadSection, RuntimeReloadStatusResponse
from .settings_schema import validate_runtime_patch

logger = logging.getLogger(f"{__package__}.settings_api")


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


def changed_runtime_updates(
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
            or (key in SECRET_FIELD_NAMES and value == "")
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


ReloadRuntimeServices = Callable[[set[str]], Awaitable[None]]
RuntimeApplyResult = dict[str, list[str]]


class SettingsAPIRuntime(SettingsAPIReads):
    """Apply runtime changes and track the target revision of each service."""

    config: object | None
    reload_runtime_services: ReloadRuntimeServices | None
    _commit_lock: asyncio.Lock
    _runtime_lock: asyncio.Lock
    _pending_runtime_reload: set[str]
    _pending_runtime_updates: dict[str, object]
    _runtime_reload_task: asyncio.Task[None] | None
    _reload_revision: int
    _reload_status: dict[str, RuntimeReloadSection]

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
