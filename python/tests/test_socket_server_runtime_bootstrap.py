from __future__ import annotations

from types import SimpleNamespace

import socket_server_bootstrap as bootstrap


def _dependencies() -> bootstrap.BootstrapDependencies:
    return bootstrap.BootstrapDependencies(
        schedule_context_factory=lambda context: ("schedule", context),
        schedule_workspace_id_provider=lambda: "workspace:test",
        schedule_interruption_epoch_provider=lambda: 7,
        permission_checker=lambda request, spec: (request, spec),
        collect_authorized_screenshot=lambda request: {"screenshot": request},
        collect_authorized_ocr=lambda request: {"ocr": request},
    )


def _runtime() -> SimpleNamespace:
    components = {
        name: object()
        for name in (
            "tool_registry",
            "mcp_manager",
            "policy_engine",
            "step_executor",
            "agent_pipeline",
            "turn_service",
            "trace_store",
            "plugin_manager",
            "schedule_store",
            "scheduler",
        )
    }
    components["tool_executor"] = SimpleNamespace(job_event_log=None)
    return SimpleNamespace(**components)


def test_bootstrap_forwards_callbacks_and_runtime_dependencies(monkeypatch) -> None:
    registry_calls = []
    runtime_calls = []
    fake_runtime = _runtime()

    registry_sentinel = object()

    def fake_registry(**kwargs):
        registry_calls.append(kwargs)
        return registry_sentinel

    def fake_create_runtime(**kwargs):
        runtime_calls.append(kwargs)
        return fake_runtime

    monkeypatch.setattr(bootstrap, "create_socket_perception_registry", fake_registry)
    monkeypatch.setattr(bootstrap, "create_agent_runtime", fake_create_runtime)

    dependencies = _dependencies()
    result = bootstrap.bootstrap_socket_runtime(dependencies)

    assert registry_calls == [{
        "permission_checker": dependencies.permission_checker,
        "collect_authorized_screenshot": dependencies.collect_authorized_screenshot,
        "collect_authorized_ocr": dependencies.collect_authorized_ocr,
    }]
    assert runtime_calls[0]["schedule_context_factory"] is dependencies.schedule_context_factory
    assert runtime_calls[0]["schedule_workspace_id_provider"] is dependencies.schedule_workspace_id_provider
    assert runtime_calls[0]["schedule_interruption_epoch_provider"] is dependencies.schedule_interruption_epoch_provider
    assert runtime_calls[0]["job_event_log"] is result.job_events
    assert runtime_calls[0]["perception_registry"] is registry_sentinel
    assert runtime_calls[0]["tool_outcome_observer"].__self__ is result.experience_metrics
    assert result.tool_executor.job_event_log is result.job_events

    for name in (
        "tool_registry",
        "mcp_manager",
        "policy_engine",
        "tool_executor",
        "step_executor",
        "agent_pipeline",
        "turn_service",
        "trace_store",
        "plugin_manager",
        "schedule_store",
        "scheduler",
    ):
        assert getattr(result, name) is getattr(fake_runtime, name)


def test_bootstrap_instances_have_isolated_socket_owned_state(monkeypatch) -> None:
    monkeypatch.setattr(bootstrap, "create_socket_perception_registry", lambda **_kwargs: object())
    monkeypatch.setattr(bootstrap, "create_agent_runtime", lambda **_kwargs: _runtime())

    first = bootstrap.bootstrap_socket_runtime(_dependencies())
    second = bootstrap.bootstrap_socket_runtime(_dependencies())

    assert first.runtime is not second.runtime
    assert first.experience_metrics is not second.experience_metrics
    assert first.job_events is not second.job_events
    assert first.perception_consent_authority is not second.perception_consent_authority
    assert first.tool_executor is not second.tool_executor
    assert first.tool_executor.job_event_log is first.job_events
    assert second.tool_executor.job_event_log is second.job_events
