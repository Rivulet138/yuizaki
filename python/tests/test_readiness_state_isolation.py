import asyncio
from types import SimpleNamespace

import pytest
from modules.system.onboarding_readiness import OnboardingReadiness
from modules.system.runtime_endpoints import build_readiness_endpoint


@pytest.mark.asyncio
async def test_readiness_endpoint_does_not_supersede_explicit_scan():
    first_model_entered = asyncio.Event()
    finish_model = asyncio.Event()
    model_calls = 0

    async def test_connection():
        nonlocal model_calls
        model_calls += 1
        if model_calls == 1:
            first_model_entered.set()
            await finish_model.wait()
        return {"ok": True, "message": "Test chat ready"}

    async def healthy():
        return True, "OK"

    client = SimpleNamespace(provider="local", model="example", test_connection=test_connection)
    onboarding = OnboardingReadiness(
        llm_client_provider=lambda: client,
        tts_client_provider=lambda: None,
        asr_manager_provider=lambda: None,
        database_repository_provider=lambda: None,
        memory_state_provider=lambda: None,
        mcp_manager_provider=lambda: None,
    )
    endpoint = build_readiness_endpoint(
        llm_health_provider=healthy,
        tts_health_provider=healthy,
        database_health_provider=healthy,
        asr_health_provider=healthy,
        ocr_health_provider=healthy,
        memory_health_provider=healthy,
        generation_manager_provider=lambda: None,
        svc_client_provider=lambda: None,
        onboarding_readiness=onboarding,
    )
    explicit = asyncio.create_task(onboarding.run())
    try:
        await asyncio.wait_for(first_model_entered.wait(), timeout=1)
        before = onboarding.snapshot()
        result = await asyncio.wait_for(endpoint(), timeout=1)
        assert result["readyForText"] is True
        assert onboarding.snapshot() == before
        assert not explicit.done()
    finally:
        finish_model.set()
        await explicit
    assert onboarding.snapshot()["runId"] == before["runId"]
    assert onboarding.snapshot()["state"] == "ready"
