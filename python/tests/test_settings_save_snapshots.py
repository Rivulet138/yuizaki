from __future__ import annotations

import asyncio

import pytest
from _settings_transaction_support import make_api
from modules.system.settings_store import SETTINGS_SECRET_MASK


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["PATCH", "POST"])
async def test_save_http_returns_get_equivalent_normalized_and_redacted_settings(tmp_path, monkeypatch, method):
    import httpx
    from fastapi import FastAPI
    from modules.system.settings_api import get_settings_api, router
    from modules.system.settings_schema import env_config

    monkeypatch.setattr(env_config.llm, "model", "environment-model")
    monkeypatch.setattr(env_config.llm, "vision_api_key", "environment-vision-secret")
    api, store = make_api(tmp_path)
    store.replace({
        "llm": {"provider": "custom", "base_url": "https://example.invalid/v1", "api_key": "existing-llm-secret"},
        "tts": {"api_key": "existing-tts-secret"},
        "asr": {"api_key": "existing-asr-secret"},
        "memory": {"qdrant_api_key": "existing-qdrant-secret"},
    })
    updates = {"timeout": "45", "profiles": {"custom": {
        "base_url": "https://example.invalid/v1/", "api_key": "profile-secret", "timeout": "55",
    }}}
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_settings_api] = lambda: api
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        response = await client.request(
            method, "/api/settings/" if method == "PATCH" else "/api/settings/llm",
            json={"llm": updates} if method == "PATCH" else updates,
        )
        assert response.status_code == 200
        payload = response.json()
        assert payload["status"] == ("success" if method == "PATCH" else "updated")
        assert payload["runtime_applied"] == []
        assert payload["runtime_changed"] == ["llm"]
        assert payload["runtime_reload"]["sections"]["llm"]["state"] == "unavailable"
        normalized = payload["normalized_settings"]
        assert normalized == (await client.get("/api/settings/")).json()
        assert normalized["llm"]["model"] == "environment-model"
        assert normalized["llm"]["timeout"] == 45.0
        assert normalized["llm"]["profiles"]["custom"]["timeout"] == 55.0
        assert normalized["llm"]["profiles"]["custom"]["base_url"] == "https://example.invalid/v1"
        for section, field in (
            ("llm", "api_key"), ("llm", "vision_api_key"), ("tts", "api_key"),
            ("asr", "api_key"), ("memory", "qdrant_api_key"),
        ):
            assert normalized[section][field] == SETTINGS_SECRET_MASK
        assert normalized["llm"]["profiles"]["custom"]["api_key"] == SETTINGS_SECRET_MASK
        assert "secret" not in response.text
    assert store.get("llm.api_key") == "existing-llm-secret"
    assert "secret" not in (tmp_path / "settings.json").read_text(encoding="utf-8")
    assert "secret" not in (tmp_path / "history.json").read_text(encoding="utf-8")


@pytest.mark.asyncio
@pytest.mark.parametrize("placeholder", ["", SETTINGS_SECRET_MASK])
async def test_unchanged_secret_post_returns_snapshot_without_saving(tmp_path, monkeypatch, placeholder):
    import httpx
    from fastapi import FastAPI
    from modules.system.settings_api import get_settings_api, router

    api, store = make_api(tmp_path)
    store.set("llm.api_key", "preserved-secret")
    expected = (await api.get_all_settings()).model_dump(mode="json")
    original_get_all = store.get_all
    reads = 0

    def get_all():
        nonlocal reads
        reads += 1
        return original_get_all()

    monkeypatch.setattr(store, "get_all", get_all)

    def unexpected_save():
        pytest.fail("An unchanged secret must not save settings")

    monkeypatch.setattr(store, "save", unexpected_save)
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_settings_api] = lambda: api
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/api/settings/llm.api_key", json=placeholder)
    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "unchanged"
    assert payload["value"] == SETTINGS_SECRET_MASK
    assert payload["normalized_settings"] == expected
    assert reads == 1  # No commit exists to reuse for this unchanged response.
    assert payload["runtime_changed"] == []
    assert "preserved-secret" not in response.text
    assert store.get("llm.api_key") == "preserved-secret"
    assert len(api._settings_history) == 0
    assert api.dynamic_config.config == {}


@pytest.mark.asyncio
async def test_save_responses_keep_their_own_committed_snapshot(tmp_path, monkeypatch):
    api, store = make_api(tmp_path)
    original_temperature = store.get("llm.temperature")
    first_committed, second_committed = asyncio.Event(), asyncio.Event()
    original_commit = api._commit_settings

    async def delay_first_response(patch):
        result = await original_commit(patch)
        if patch["llm"]["model"] == "first":
            first_committed.set()
            await second_committed.wait()
        else:
            second_committed.set()
        return result

    async def save_second():
        await first_committed.wait()
        return await api.update_settings({"llm": {"model": "second", "temperature": 0.7}})

    monkeypatch.setattr(api, "_commit_settings", delay_first_response)
    first, second = await asyncio.wait_for(asyncio.gather(
        api.set_setting("llm.model", "first"), save_second(),
    ), timeout=5)
    assert first.normalized_settings.llm.model == "first"
    assert first.normalized_settings.llm.temperature == original_temperature
    assert second.normalized_settings.llm.model == "second"
    assert second.normalized_settings.llm.temperature == 0.7
    assert second.normalized_settings == await api.get_all_settings()
    await api.rollback_changes(1)
    assert (await api.get_all_settings()).llm.model == "first"
    assert second.normalized_settings.llm.model == "second"


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["PATCH", "POST"])
@pytest.mark.parametrize("failure_stage", ["validation", "save", "dynamic"])
async def test_failed_save_has_no_normalized_success_snapshot(tmp_path, monkeypatch, method, failure_stage):
    import httpx
    from fastapi import FastAPI
    from modules.system.settings_api import get_settings_api, router

    api, store = make_api(tmp_path)
    await api.update_settings({"llm": {"model": "original"}})
    before = store.get_all()
    disk_before = (tmp_path / "settings.json").read_bytes()
    dynamic_before = api.dynamic_config.get_all()
    history_count = len(api._settings_history)
    reload_before = await api.get_runtime_reload_status()

    def fail_save():
        raise OSError("synthetic save failure")

    async def fail_dynamic(_updates):
        raise RuntimeError("synthetic dynamic failure")

    if failure_stage == "save":
        monkeypatch.setattr(store, "save", fail_save)
    elif failure_stage == "dynamic":
        monkeypatch.setattr(api.dynamic_config, "update_batch", fail_dynamic)
    updates = {"temperature": "invalid"} if failure_stage == "validation" else {"model": "failed"}
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_settings_api] = lambda: api
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test",
    ) as client:
        response = await client.request(
            method, "/api/settings/" if method == "PATCH" else "/api/settings/llm",
            json={"llm": updates} if method == "PATCH" else updates,
        )
    assert response.status_code == (422 if failure_stage == "validation" else 500)
    assert "normalized_settings" not in response.text
    assert store.get_all() == before
    assert (tmp_path / "settings.json").read_bytes() == disk_before
    assert api.dynamic_config.get_all() == dynamic_before
    assert len(api._settings_history) == history_count
    assert api.config.llm.model == "original"
    assert await api.get_runtime_reload_status() == reload_before


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["PATCH", "POST"])
async def test_save_snapshot_does_not_reread_store_after_persisting(tmp_path, monkeypatch, method):
    api, store = make_api(tmp_path)
    saved = False
    reads = 0
    original_get_all, original_save = store.get_all, store.save

    def save():
        nonlocal saved
        original_save()
        saved = True

    def get_all():
        nonlocal reads
        reads += 1
        assert not saved, "The response must use the committed snapshot without a store readback"
        return original_get_all()

    monkeypatch.setattr(store, "save", save)
    monkeypatch.setattr(store, "get_all", get_all)
    if method == "PATCH":
        response = await api.update_settings({"llm": {"model": "saved"}})
    else:
        response = await api.set_setting("llm.model", "saved")
    assert saved
    assert reads == 2  # Existing transaction base and rollback snapshot reads only.
    assert response.normalized_settings.llm.model == "saved"


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["PATCH", "POST"])
async def test_saving_during_slow_reload_returns_http_snapshot_without_store_readback(tmp_path, monkeypatch, method):
    import httpx
    from fastapi import FastAPI
    from modules.system.settings_api import get_settings_api, router

    started, finish = asyncio.Event(), asyncio.Event()

    async def reload(sections):
        if api.config.llm.model == "first":
            started.set()
            await finish.wait()

    api, store = make_api(tmp_path, reload)
    await api.update_settings({"llm": {"model": "first"}})
    await asyncio.wait_for(started.wait(), timeout=2)
    reads, saved = 0, False
    original_get_all, original_save = store.get_all, store.save

    def get_all():
        nonlocal reads
        reads += 1
        assert not saved, "No store readback after this commit"
        return original_get_all()

    def save():
        nonlocal saved
        original_save()
        saved = True

    monkeypatch.setattr(store, "get_all", get_all)
    monkeypatch.setattr(store, "save", save)
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_settings_api] = lambda: api
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await asyncio.wait_for(client.request(
                method, "/api/settings/" if method == "PATCH" else "/api/settings/llm.model",
                json={"llm": {"model": "latest"}} if method == "PATCH" else "latest",
            ), timeout=2)
        assert response.status_code == 200
        assert response.json()["normalized_settings"]["llm"]["model"] == "latest"
        assert response.json()["runtime_reload"]["sections"]["llm"]["state"] == "pending"
        assert response.json()["runtime_applied"] == []
        assert api.config.llm.model == "first"
        assert saved and reads == 2
    finally:
        finish.set()
        await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
    assert reads == 2
    assert api.config.llm.model == "latest"
