from __future__ import annotations

import asyncio

import pytest
from _settings_transaction_support import make_api
from modules.system.settings_store import SETTINGS_SECRET_MASK


@pytest.mark.asyncio
async def test_slow_reload_coalesces_disjoint_sections_and_latest_fields(tmp_path):
    started, finish = asyncio.Event(), asyncio.Event()
    seen = []

    async def reload(sections):
        seen.append((set(sections), api.config.llm.model, api.config.llm.temperature, api.config.memory.qdrant_url))
        if len(seen) == 1:
            started.set()
            await finish.wait()

    api, store = make_api(tmp_path, reload)
    await api.update_settings({"llm": {"model": "first"}})
    await asyncio.wait_for(started.wait(), timeout=2)
    try:
        await asyncio.wait_for(api.update_settings({"llm": {"model": "latest"}}), timeout=2)
        await asyncio.wait_for(api.update_settings({"memory": {"qdrant_url": "https://example.invalid/"}}), timeout=2)
        latest = await asyncio.wait_for(api.update_settings({"llm": {"temperature": 0.6}}), timeout=2)
        assert latest.normalized_settings.llm.model == "latest"
        assert latest.normalized_settings.memory.qdrant_url == "https://example.invalid"
        assert api.config.llm.model == "first"
        assert len(seen) == 1
    finally:
        finish.set()
        await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
    assert seen[1] == ({"llm", "memory"}, "latest", 0.6, "https://example.invalid")
    assert len(seen) == 2
    assert store.get("llm.model") == api.config.llm.model == "latest"
    for section in ("llm", "memory"):
        status = (await api.get_runtime_reload_status()).sections[section]
        assert status.state == "applied"
        assert status.applied_revision == status.target_revision


@pytest.mark.asyncio
async def test_hot_field_waits_for_config_stability_without_extra_service_reload(tmp_path):
    started, finish = asyncio.Event(), asyncio.Event()
    seen = []

    async def reload(sections):
        seen.append(set(sections))
        before = api.config.llm.temperature
        started.set()
        await finish.wait()
        assert api.config.llm.temperature == before

    api, _ = make_api(tmp_path, reload)
    await api.update_settings({"memory": {"qdrant_url": "https://example.invalid"}})
    await asyncio.wait_for(started.wait(), timeout=2)
    try:
        result = await asyncio.wait_for(api.update_settings({"llm": {"temperature": 0.4}}), timeout=2)
        assert result.runtime_applied == []
        assert result.runtime_changed == ["llm"]
        assert result.runtime_reload.sections["llm"].state == "pending"
    finally:
        finish.set()
        await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
    assert seen == [{"memory"}]
    assert api.config.llm.temperature == 0.4
    status = (await api.get_runtime_reload_status()).sections["llm"]
    assert status.state == "applied"
    assert status.applied_revision == status.target_revision


@pytest.mark.asyncio
async def test_latest_queued_reload_failure_stays_failed_and_retries_without_saving(tmp_path, monkeypatch):
    started, finish = asyncio.Event(), asyncio.Event()
    calls = []

    async def reload(sections):
        calls.append(api.config.llm.model)
        if len(calls) == 1:
            started.set()
            await finish.wait()
        elif len(calls) == 2:
            raise RuntimeError("provider-secret")

    api, store = make_api(tmp_path, reload)
    first = await api.update_settings({"llm": {"model": "first"}})
    await asyncio.wait_for(started.wait(), timeout=2)
    try:
        latest = await asyncio.wait_for(api.update_settings({"llm": {"model": "latest"}}), timeout=2)
    finally:
        finish.set()
        await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
    failed = (await api.get_runtime_reload_status()).sections["llm"]
    assert failed.state == "failed"
    assert failed.error == "runtime_reload_failed"
    assert failed.target_revision == latest.runtime_reload.sections["llm"].target_revision
    assert failed.applied_revision == first.runtime_reload.sections["llm"].target_revision
    assert store.get("llm.model") == api.config.llm.model == "latest"
    assert "provider-secret" not in failed.model_dump_json()
    history_count = len(api._settings_history)

    def unexpected_save():
        pytest.fail("Retry must not persist settings")

    monkeypatch.setattr(store, "save", unexpected_save)
    await api.retry_runtime_reload({"llm": failed.target_revision})
    await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
    applied = (await api.get_runtime_reload_status()).sections["llm"]
    assert applied.state == "applied"
    assert applied.target_revision == applied.applied_revision == failed.target_revision
    assert len(api._settings_history) == history_count
    assert calls == ["first", "latest", "latest"]


@pytest.mark.asyncio
@pytest.mark.parametrize("credential,base_url", [("api_key", "base_url"), ("vision_api_key", "vision_base_url")])
async def test_queued_connection_switch_drops_previous_queued_credential(tmp_path, credential, base_url):
    started, finish = asyncio.Event(), asyncio.Event()
    seen = []

    async def reload(sections):
        seen.append((getattr(api.config.llm, base_url), getattr(api.config.llm, credential)))
        if len(seen) == 1:
            started.set()
            await finish.wait()
            assert getattr(api.config.llm, credential) == "initial-secret"

    api, store = make_api(tmp_path, reload)
    provider = "provider" if credential == "api_key" else "vision_provider"
    await api.update_settings({"llm": {"model": "first", provider: "custom", base_url: "https://old.example/v1", credential: "initial-secret"}})
    await asyncio.wait_for(started.wait(), timeout=2)
    try:
        await asyncio.wait_for(api.update_settings({"llm": {credential: "queued-secret"}}), timeout=2)
        result = await asyncio.wait_for(api.update_settings({"llm": {base_url: "https://new.example/v1", credential: SETTINGS_SECRET_MASK}}), timeout=2)
        assert store.get(f"llm.{credential}") == ""
        assert getattr(result.normalized_settings.llm, credential) == ""
        assert "secret" not in result.model_dump_json()
    finally:
        finish.set()
        await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
    assert seen == [("https://old.example/v1", "initial-secret"), ("https://new.example/v1", "")]
    assert getattr(api.config.llm, credential) == ""


@pytest.mark.asyncio
async def test_vault_sync_supersedes_queued_credentials_and_waits_for_reload(tmp_path):
    started, finish = asyncio.Event(), asyncio.Event()
    synced_started, synced_finish = asyncio.Event(), asyncio.Event()
    seen = []

    async def reload(sections):
        seen.append((api.config.llm.model, api.config.llm.api_key))
        if len(seen) == 1:
            started.set()
            await finish.wait()
            assert api.config.llm.api_key == "initial-secret"
        else:
            synced_started.set()
            await synced_finish.wait()
            assert api.config.llm.api_key == "vault-secret"

    api, store = make_api(tmp_path, reload)
    await api.update_settings({"llm": {"model": "first", "api_key": "initial-secret"}})
    await asyncio.wait_for(started.wait(), timeout=2)
    syncing = None
    try:
        await asyncio.wait_for(api.update_settings({"llm": {"model": "latest", "api_key": "queued-secret"}}), timeout=2)
        syncing = asyncio.create_task(api.reload_provider_credentials({"llm.api_key": "vault-secret"}))
        completed, _ = await asyncio.wait({syncing}, timeout=0.05)
        assert not completed
        assert api.config.llm.api_key == "initial-secret"
        finish.set()
        await asyncio.wait_for(synced_started.wait(), timeout=2)
        assert not syncing.done()
        assert api.config.llm.model == "latest"
        assert api.config.llm.api_key == "vault-secret"
        synced_finish.set()
        await asyncio.wait_for(syncing, timeout=2)
    finally:
        finish.set()
        synced_finish.set()
        if syncing is not None:
            await syncing
        await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
    assert seen == [("first", "initial-secret"), ("latest", "vault-secret")]
    assert store.get("llm.api_key") == api.config.llm.api_key == "vault-secret"
    assert "secret" not in (tmp_path / "settings.json").read_text(encoding="utf-8")


@pytest.mark.asyncio
async def test_queued_model_reversion_replaces_intermediate_intent(tmp_path):
    started, finish = asyncio.Event(), asyncio.Event()
    seen = []

    async def reload(sections):
        seen.append(api.config.llm.model)
        if len(seen) == 1:
            started.set()
            await finish.wait()
            assert api.config.llm.model == "A"

    api, store = make_api(tmp_path, reload)
    await api.update_settings({"llm": {"model": "A"}})
    await asyncio.wait_for(started.wait(), timeout=2)
    try:
        second = await asyncio.wait_for(api.update_settings({"llm": {"model": "B"}}), timeout=2)
        reverted = await asyncio.wait_for(api.update_settings({"llm": {"model": "A"}}), timeout=2)
        assert reverted.normalized_settings.llm.model == "A"
        assert reverted.runtime_reload.sections["llm"].target_revision > second.runtime_reload.sections["llm"].target_revision
        assert reverted.runtime_reload.sections["llm"].state == "pending"
        assert api._pending_runtime_updates["llm"]["model"] == "A"
    finally:
        finish.set()
        await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
    assert seen == ["A", "A"]
    assert store.get("llm.model") == api.config.llm.model == "A"
    status = (await api.get_runtime_reload_status()).sections["llm"]
    assert status.state == "applied"
    assert status.target_revision == status.applied_revision == reverted.runtime_reload.sections["llm"].target_revision


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel_latest", [False, True])
async def test_cancelled_reload_and_pending_intent_are_explicitly_retryable(tmp_path, monkeypatch, cancel_latest):
    started, finish = asyncio.Event(), asyncio.Event()
    latest_started, latest_finish = asyncio.Event(), asyncio.Event()
    calls = []

    async def reload(sections):
        calls.append(api.config.llm.model)
        if len(calls) == 1:
            started.set()
            await finish.wait()
        elif len(calls) == 2 and cancel_latest:
            latest_started.set()
            await latest_finish.wait()

    api, store = make_api(tmp_path, reload)
    first = await api.update_settings({"llm": {"model": "first"}})
    await asyncio.wait_for(started.wait(), timeout=2)
    try:
        latest = await asyncio.wait_for(api.update_settings({"llm": {"model": "latest"}}), timeout=2)
        target = latest.runtime_reload.sections["llm"].target_revision
        if cancel_latest:
            finish.set()
            await asyncio.wait_for(latest_started.wait(), timeout=2)
        task = api._runtime_reload_task
        assert task is not None
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        failed = (await api.get_runtime_reload_status()).sections["llm"]
        assert failed.target_revision == target
        assert failed.state == "failed"
        assert failed.error == "runtime_reload_cancelled"
        assert failed.applied_revision == (first.runtime_reload.sections["llm"].target_revision if cancel_latest else None)
        assert store.get("llm.model") == "latest"
        history_count = len(api._settings_history)

        def unexpected_save():
            pytest.fail("Retry must reuse the committed target")

        monkeypatch.setattr(store, "save", unexpected_save)
        await api.retry_runtime_reload({"llm": target})
        await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
        applied = (await api.get_runtime_reload_status()).sections["llm"]
        assert applied.target_revision == applied.applied_revision == target
        assert applied.state == "applied"
        assert api.config.llm.model == "latest"
        assert len(api._settings_history) == history_count
        assert calls == (["first", "latest", "latest"] if cancel_latest else ["first", "latest"])
    finally:
        finish.set()
        latest_finish.set()
        await api.wait_for_runtime_reload_idle()


@pytest.mark.asyncio
async def test_queued_config_apply_failure_retains_committed_snapshot_for_retry(tmp_path, monkeypatch):
    from modules.system import runtime_config

    started, finish = asyncio.Event(), asyncio.Event()
    calls = []

    async def reload(sections):
        calls.append(api.config.llm.model)
        if len(calls) == 1:
            started.set()
            await finish.wait()

    api, store = make_api(tmp_path, reload)
    original_apply = runtime_config.apply_runtime_config
    fail_once = True

    def apply(config, updates, **kwargs):
        nonlocal fail_once
        if config is api.config and updates.get("llm", {}).get("model") == "latest" and fail_once:
            fail_once = False
            raise RuntimeError("provider-secret")
        return original_apply(config, updates, **kwargs)

    monkeypatch.setattr(runtime_config, "apply_runtime_config", apply)
    await api.update_settings({"llm": {"model": "first"}})
    await asyncio.wait_for(started.wait(), timeout=2)
    try:
        latest = await asyncio.wait_for(api.update_settings({"llm": {"model": "latest"}}), timeout=2)
    finally:
        finish.set()
        await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
    failed = (await api.get_runtime_reload_status()).sections["llm"]
    target = latest.runtime_reload.sections["llm"].target_revision
    assert failed.target_revision == target
    assert failed.state == "failed"
    assert failed.error == "runtime_reload_failed"
    assert "secret" not in failed.model_dump_json()
    assert store.get("llm.model") == "latest"
    assert api.config.llm.model == "first"
    assert api._pending_runtime_updates["llm"]["model"] == "latest"
    await api.retry_runtime_reload({"llm": target})
    await asyncio.wait_for(api.wait_for_runtime_reload_idle(), timeout=2)
    applied = (await api.get_runtime_reload_status()).sections["llm"]
    assert applied.target_revision == applied.applied_revision == target
    assert applied.state == "applied"
    assert api.config.llm.model == "latest"
    assert calls == ["first", "latest"]
