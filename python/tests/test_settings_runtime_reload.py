from __future__ import annotations

import asyncio

import pytest
from _settings_transaction_support import make_api
from fastapi import HTTPException


@pytest.mark.asyncio
async def test_reload_failure_query_and_same_value_save_recovers(tmp_path):
    calls = []

    async def reload(sections):
        calls.append(sections)
        if len(calls) == 1:
            raise RuntimeError("provider secret must not reach status")

    api, store = make_api(tmp_path, reload)
    result = await api.update_settings({"llm": {"model": "target"}})
    assert result.runtime_applied == []
    assert result.runtime_reload.sections["llm"].state == "pending"
    assert result.normalized_settings.llm.model == "target"
    await api.wait_for_runtime_reload_idle()
    assert result.normalized_settings == await api.get_all_settings()
    failed = await api.get_runtime_reload_status()
    assert failed.sections["llm"].state == "failed"
    assert "secret" not in failed.model_dump_json()
    assert store.get("llm.model") == "target"
    await api.update_settings({"llm": {"model": "target"}})
    await api.wait_for_runtime_reload_idle()
    applied = (await api.get_runtime_reload_status()).sections["llm"]
    assert applied.state == "applied"
    assert applied.applied_revision == applied.target_revision
    assert calls == [{"llm"}, {"llm"}]


@pytest.mark.asyncio
async def test_retry_rejects_stale_target_and_retries_current_without_saving(tmp_path):
    calls = []

    async def reload(sections):
        calls.append(api.config.llm.model)
        if len(calls) < 3:
            raise RuntimeError("unavailable")

    api, _ = make_api(tmp_path, reload)
    await api.update_settings({"llm": {"model": "old"}})
    await api.wait_for_runtime_reload_idle()
    old = (await api.get_runtime_reload_status()).sections["llm"].target_revision
    await api.update_settings({"llm": {"model": "latest"}})
    await api.wait_for_runtime_reload_idle()
    current = (await api.get_runtime_reload_status()).sections["llm"].target_revision
    with pytest.raises(HTTPException) as error:
        await api.retry_runtime_reload({"llm": old})
    assert error.value.status_code == 409
    history_count = len(api._settings_history)
    await api.retry_runtime_reload({"llm": current})
    await api.wait_for_runtime_reload_idle()
    assert calls == ["old", "latest", "latest"]
    assert len(api._settings_history) == history_count


@pytest.mark.asyncio
@pytest.mark.parametrize("old_fails", [False, True])
async def test_reload_keeps_target_config_stable_until_completion(tmp_path, old_fails):
    started, finish = asyncio.Event(), asyncio.Event()
    latest_started, latest_finish = asyncio.Event(), asyncio.Event()
    seen = []

    async def reload(sections):
        assert sections == {"llm"}
        model = api.config.llm.model
        seen.append(model)
        if model == "first":
            started.set()
            await finish.wait()
        else:
            latest_started.set()
            await latest_finish.wait()
        seen.append(api.config.llm.model)
        if model == "first" and old_fails:
            raise RuntimeError("provider-secret")

    api, store = make_api(tmp_path, reload)
    first = await api.update_settings({"llm": {"model": "first"}})
    old_revision = first.runtime_reload.sections["llm"].target_revision
    await asyncio.wait_for(started.wait(), timeout=2)
    try:
        second = await asyncio.wait_for(api.update_settings({"llm": {"model": "second"}}), timeout=2)
        assert second.normalized_settings.llm.model == "second"
        assert second.runtime_applied == []
        assert second.runtime_changed == ["llm"]
        assert second.runtime_reload.sections["llm"].state == "pending"
        assert store.get("llm.model") == "second"
        assert api.config.llm.model == "first"
        latest = await asyncio.wait_for(api.update_settings({"llm": {"model": "latest", "temperature": 0.4}}), timeout=2)
        target = latest.runtime_reload.sections["llm"].target_revision
        assert target > second.runtime_reload.sections["llm"].target_revision > old_revision
        assert api.config.llm.model == "first"
        assert seen == ["first"]
        finish.set()
        await asyncio.wait_for(latest_started.wait(), timeout=2)
        status = (await api.get_runtime_reload_status()).sections["llm"]
        assert status.state == "applying"
        assert status.target_revision == target
        assert status.applied_revision == (None if old_fails else old_revision)
        assert status.error is None
        assert api.config.llm.model == "latest"
        assert api.config.llm.temperature == 0.4
        latest_finish.set()
        await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
        applied = (await api.get_runtime_reload_status()).sections["llm"]
        assert applied.state == "applied"
        assert applied.applied_revision == applied.target_revision == target
        assert seen == ["first", "first", "latest", "latest"]
        assert "provider-secret" not in (await api.get_runtime_reload_status()).model_dump_json()
    finally:
        finish.set()
        latest_finish.set()
        await api.wait_for_runtime_reload_idle()


@pytest.mark.asyncio
async def test_runtime_http_contract_and_validation(tmp_path):
    import httpx
    from fastapi import FastAPI
    from modules.system.settings_api import get_settings_api, router

    async def reload(sections):
        raise RuntimeError("temporary failure")

    api, _ = make_api(tmp_path, reload)
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_settings_api] = lambda: api
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        response = await client.patch("/api/settings/", json={"llm": {"model": "saved"}})
        assert response.status_code == 200
        assert response.json()["runtime_applied"] == []
        await api.wait_for_runtime_reload_idle()
        status = await client.get("/api/settings/runtime/status")
        assert status.status_code == 200
        target = status.json()["sections"]["llm"]
        assert target["state"] == "failed"
        assert target["error"] == "runtime_reload_failed"
        assert (await client.post("/api/settings/runtime/retry", json={"targets": {}})).status_code == 422
        assert (await client.post("/api/settings/runtime/retry", json={"targets": {"llm": -1}})).status_code == 409
        retry = await client.post("/api/settings/runtime/retry", json={"targets": {"llm": target["target_revision"]}})
        assert retry.status_code == 200
        assert retry.json()["sections"]["llm"]["state"] == "pending"
        await api.wait_for_runtime_reload_idle()


@pytest.mark.asyncio
async def test_missing_reload_callback_is_unavailable_not_applied(tmp_path):
    api, _ = make_api(tmp_path)
    response = await api.update_settings({"llm": {"model": "needs-service"}})
    assert response.runtime_applied == []
    status = response.runtime_reload.sections["llm"]
    assert status.state == "unavailable"
    with pytest.raises(HTTPException) as error:
        await api.retry_runtime_reload({"llm": status.target_revision})
    assert error.value.status_code == 503


@pytest.mark.asyncio
async def test_new_field_change_invalidates_failed_target_revision(tmp_path):
    async def reload(sections):
        raise RuntimeError("unavailable")

    api, _ = make_api(tmp_path, reload)
    await api.update_settings({"llm": {"model": "target"}})
    await api.wait_for_runtime_reload_idle()
    previous = (await api.get_runtime_reload_status()).sections["llm"].target_revision
    await api.update_settings({"llm": {"temperature": 0.4}})
    await api.wait_for_runtime_reload_idle()
    current = (await api.get_runtime_reload_status()).sections["llm"].target_revision
    assert current > previous
    with pytest.raises(HTTPException) as error:
        await api.retry_runtime_reload({"llm": previous})
    assert error.value.status_code == 409


@pytest.mark.asyncio
async def test_vault_sync_cannot_mutate_config_during_reload(tmp_path):
    started, finish = asyncio.Event(), asyncio.Event()
    seen = []

    async def reload(sections):
        if not seen:
            seen.append(api.config.llm.api_key)
            started.set()
            await finish.wait()
            seen.append(api.config.llm.api_key)

    api, store = make_api(tmp_path, reload)
    await api.update_settings({"llm": {"model": "target", "api_key": "before-sync"}})
    await started.wait()
    syncing = asyncio.create_task(api.reload_provider_credentials({"llm.api_key": "after-sync"}))
    completed, _ = await asyncio.wait({syncing}, timeout=0.05)
    assert not completed
    finish.set()
    await syncing
    await api.wait_for_runtime_reload_idle()
    assert seen == ["before-sync", "before-sync"]
    assert store.get("llm.api_key") == "after-sync"
    assert api.config.llm.api_key == "after-sync"
