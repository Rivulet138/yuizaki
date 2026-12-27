from __future__ import annotations

import asyncio

import pytest
from _settings_transaction_support import make_api
from fastapi import HTTPException
from modules.system.settings_schema import PersistedSettingsSchema
from modules.system.settings_store import SETTINGS_SECRET_MASK


@pytest.mark.asyncio
async def test_concurrent_patch_set_reset_merge_latest_and_rollback(tmp_path):
    api, store = make_api(tmp_path)
    await api.set_setting("llm.timeout", 45)
    original_commit = api._commit_settings
    arrived = 0
    ready = asyncio.Event()

    async def rendezvous(*args, **kwargs):
        nonlocal arrived
        arrived += 1
        if arrived == 3:
            ready.set()
        await ready.wait()
        return await original_commit(*args, **kwargs)

    api._commit_settings = rendezvous
    await asyncio.gather(
        api.set_setting("llm.model", "new-model"),
        api.update_settings({"llm": {"temperature": 0.3}}),
        api.delete_setting("llm.timeout"),
    )
    assert store.get("llm.model") == "new-model"
    assert store.get("llm.temperature") == 0.3
    assert store.get("llm.timeout") == PersistedSettingsSchema().llm.timeout
    await api.rollback_changes(3)
    assert store.get("llm.timeout") == 45
    assert store.get("llm.model") == PersistedSettingsSchema().llm.model


@pytest.mark.asyncio
async def test_concurrent_secret_placeholder_preserves_latest_secret_and_rollback(tmp_path):
    api, store = make_api(tmp_path)
    store.set("llm.api_key", "initial-test-secret")
    await asyncio.gather(
        api.update_settings({"llm": {"api_key": "new-test-secret"}}),
        api.update_settings({"llm": {"api_key": SETTINGS_SECRET_MASK, "model": "latest"}}),
    )
    assert store.get("llm.api_key") == "new-test-secret"
    await api.rollback_changes(1)
    assert store.get("llm.api_key") == "new-test-secret"
    assert "test-secret" not in (tmp_path / "settings.json").read_text(encoding="utf-8")
    assert "test-secret" not in (tmp_path / "history.json").read_text(encoding="utf-8")


@pytest.mark.asyncio
async def test_invalid_patch_and_failed_dynamic_update_leave_commit_unchanged(tmp_path, monkeypatch):
    api, store = make_api(tmp_path)
    await api.update_settings({"llm": {"model": "original"}})
    before = store.get_all()
    history_count = len(api._settings_history)
    with pytest.raises(HTTPException) as error:
        await api.update_settings({"llm": {"temperature": "invalid"}})
    assert error.value.status_code == 422
    assert len(api._settings_history) == history_count

    async def fail(_updates):
        raise RuntimeError("dynamic update failed")

    monkeypatch.setattr(api.dynamic_config, "update_batch", fail)
    with pytest.raises(RuntimeError):
        await api.update_settings({"llm": {"model": "failed"}})
    assert store.get_all() == before
    assert len(api._settings_history) == history_count
    assert api.config.llm.model == "original"


@pytest.mark.asyncio
async def test_profile_field_patch_preserves_other_profiles_and_fields(tmp_path):
    api, store = make_api(tmp_path)
    await api.update_settings({"llm": {"profiles": {
        "custom": {"model": "custom-new", "timeout": 55},
        "ollama": {"model": "other-new"},
    }}})
    await api.update_settings({"llm": {"temperature": 0.4, "profiles": {"custom": {"temperature": 0.4}}}})
    assert store.get("llm.profiles.custom.model") == "custom-new"
    assert store.get("llm.profiles.custom.timeout") == 55
    assert store.get("llm.profiles.ollama.model") == "other-new"
