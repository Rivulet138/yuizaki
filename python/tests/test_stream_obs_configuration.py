from __future__ import annotations

import pytest
from modules.system.stream_runtime import StreamRuntime
from routes.system_api import create_system_router


def test_obs_configuration_is_memory_only_and_redacts_password() -> None:
    stream = StreamRuntime()

    configured = stream.configure_obs({
        "endpoint": "ws://127.0.0.1:4455",
        "password": "super-secret",
    })

    assert configured["ok"] is True
    assert configured["passwordConfigured"] is True
    assert configured["endpoint"] == "ws://127.0.0.1:4455"
    snapshot = stream.snapshot()
    assert snapshot["adapter"]["configured"] is True
    assert snapshot["adapter"]["endpoint"] == "ws://127.0.0.1:4455"
    assert snapshot["adapter"]["passwordConfigured"] is True
    assert "super-secret" not in repr(configured)
    assert "super-secret" not in repr(snapshot)


def test_obs_configuration_requires_explicit_remote_opt_in() -> None:
    stream = StreamRuntime()
    with pytest.raises(ValueError, match="allowRemote"):
        stream.configure_obs({"endpoint": "ws://192.168.1.20:4455"})

    configured = stream.configure_obs({
        "endpoint": "wss://192.168.1.20:4455",
        "allowRemote": True,
    })
    assert configured["remoteAllowed"] is True
    assert stream.snapshot()["adapter"]["remoteAllowed"] is True


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://127.0.0.1:4455",
        "ws://user:password@127.0.0.1:4455",
        "ws://127.0.0.1:4455/?token=secret",
    ],
)
def test_obs_configuration_rejects_unsafe_endpoint(endpoint: str) -> None:
    stream = StreamRuntime()
    with pytest.raises(ValueError):
        stream.configure_obs({"endpoint": endpoint})
    assert stream.snapshot()["adapter"] is None


def test_obs_configuration_can_clear_runtime_adapter() -> None:
    stream = StreamRuntime()
    stream.configure_obs({"endpoint": "ws://localhost:4455", "password": "secret"})
    cleared = stream.configure_obs({"endpoint": "", "clearPassword": True})
    assert cleared["configured"] is False
    assert stream.snapshot()["adapter"] is None


def test_obs_configuration_route_is_exposed() -> None:
    router = create_system_router(
        health_handler=dict,
        readiness_handler=dict,
        system_status_handler=dict,
        stream_obs_configure_handler=lambda _payload: {"ok": True},
    )
    assert "/api/system/stream/obs" in {route.path for route in router.routes}
