"""Endpoint factories and compatible imports for runtime composition."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Coroutine
from typing import TYPE_CHECKING, Any

from fastapi.responses import JSONResponse

from ..agent.capability_registry import CapabilityRegistry
from ..agent.orchestration_registry import OrchestrationRegistry
from .platform_capabilities import build_platform_capability_snapshot
from .runtime_companion_endpoints import (
    build_activity_frame_endpoints,
    build_companion_opportunity_outcome_endpoint,
    build_companion_runtime_endpoint,
    build_heartbeat_goal_cancel_endpoint,
    build_heartbeat_status_endpoint,
)
from .runtime_connector_endpoints import (
    build_connector_registry_endpoint,
    build_disable_connector_endpoint,
    build_provider_registry_endpoint,
)
from .runtime_extension_endpoints import (
    build_add_mcp_endpoint,
    build_agent_plugin_lifecycle_endpoint,
    build_agent_plugin_state_endpoint,
    build_imported_skills_state_endpoint,
    build_install_mcp_preset_endpoint,
    build_mcp_state_endpoint,
    build_refresh_mcp_endpoint,
    build_remove_imported_skills_endpoint,
    build_remove_mcp_endpoint,
    build_save_imported_skills_endpoint,
    build_toggle_agent_plugin_endpoint,
    build_toggle_mcp_endpoint,
    build_update_agent_plugin_config_endpoint,
)
from .runtime_memory_endpoints import (
    build_memory_pipeline_query_endpoint,
    build_memory_query_request_payload,
)
from .runtime_schedule_endpoints import (
    build_cancel_schedule_endpoint,
    build_create_interval_schedule_endpoint,
    build_create_once_schedule_endpoint,
    build_remove_schedule_endpoint,
    build_run_schedule_now_endpoint,
    build_schedules_state_endpoint,
    build_toggle_schedule_endpoint,
)
from .runtime_voice_endpoints import (
    build_voice_diagnostics_begin_endpoint,
    build_voice_diagnostics_comfort_endpoint,
    build_voice_diagnostics_comfort_signal_endpoint,
    build_voice_diagnostics_endpoint,
    build_voice_diagnostics_sample_endpoint,
)

if TYPE_CHECKING:
    from .onboarding_readiness import OnboardingReadiness

__all__ = [
    "build_active_workspace_endpoint",
    "build_activity_frame_endpoints",
    "build_add_mcp_endpoint",
    "build_agent_plugin_lifecycle_endpoint",
    "build_agent_plugin_state_endpoint",
    "build_agent_trace_state_endpoint",
    "build_cancel_schedule_endpoint",
    "build_capabilities_state_endpoint",
    "build_capability_snapshot",
    "build_clear_permissions_endpoint",
    "build_companion_opportunity_outcome_endpoint",
    "build_companion_runtime_endpoint",
    "build_connector_registry_endpoint",
    "build_create_interval_schedule_endpoint",
    "build_create_once_schedule_endpoint",
    "build_disable_connector_endpoint",
    "build_experience_metrics_endpoint",
    "build_health_endpoint",
    "build_heartbeat_goal_cancel_endpoint",
    "build_heartbeat_status_endpoint",
    "build_imported_skills_state_endpoint",
    "build_install_mcp_preset_endpoint",
    "build_mcp_state_endpoint",
    "build_memory_pipeline_query_endpoint",
    "build_memory_query_request_payload",
    "build_orchestration_snapshot",
    "build_orchestration_state_endpoint",
    "build_permissions_state_endpoint",
    "build_platform_capability_endpoint",
    "build_provider_registry_endpoint",
    "build_readiness_endpoint",
    "build_refresh_mcp_endpoint",
    "build_remove_imported_skills_endpoint",
    "build_remove_mcp_endpoint",
    "build_remove_schedule_endpoint",
    "build_revoke_permission_endpoint",
    "build_run_schedule_now_endpoint",
    "build_save_imported_skills_endpoint",
    "build_schedules_state_endpoint",
    "build_system_status_endpoint",
    "build_toggle_agent_plugin_endpoint",
    "build_toggle_mcp_endpoint",
    "build_toggle_schedule_endpoint",
    "build_update_agent_plugin_config_endpoint",
    "build_voice_diagnostics_begin_endpoint",
    "build_voice_diagnostics_comfort_endpoint",
    "build_voice_diagnostics_comfort_signal_endpoint",
    "build_voice_diagnostics_endpoint",
    "build_voice_diagnostics_sample_endpoint",
]


def build_capability_snapshot(registry: Any) -> dict[str, Any]:
    return CapabilityRegistry(registry).snapshot()


def build_orchestration_snapshot() -> dict[str, Any]:
    return OrchestrationRegistry().snapshot()


def build_active_workspace_endpoint(
    *,
    active_workspace_state: Any,
    db_repo_provider: Callable[[], Any],
) -> Callable[[dict[str, Any]], JSONResponse | dict[str, Any]]:
    def _endpoint(payload: dict[str, Any]) -> JSONResponse | dict[str, Any]:
        workspace_id = str(payload.get("workspace_id") or "default").strip() or "default"
        db_repo = db_repo_provider()
        if db_repo is not None and hasattr(db_repo, "list_workspaces"):
            workspaces = db_repo.list_workspaces()
            if not any(isinstance(item, dict) and item.get("id") == workspace_id for item in workspaces):
                return JSONResponse({"error": "workspace_not_found", "workspace_id": workspace_id}, status_code=404)
        active_workspace_id = active_workspace_state.set(workspace_id)
        return {
            "ok": True,
            "workspace_id": active_workspace_id,
            "companion": db_repo.get_workspace_companion(active_workspace_id) if db_repo else None,
        }

    return _endpoint


def build_capabilities_state_endpoint(
    *,
    tool_registry_provider: Callable[[], Any],
    capability_snapshot_builder: Callable[[Any], dict[str, Any]],
) -> Callable[[], dict[str, Any]]:
    def _endpoint() -> dict[str, Any]:
        registry = tool_registry_provider()
        if registry is None:
            return {
                "capabilities": [],
                "summary": {
                    "total": 0,
                    "builtin": 0,
                    "plugin": 0,
                    "mcp": 0,
                    "skill": 0,
                    "command": 0,
                    "approval_required": 0,
                },
            }

        return capability_snapshot_builder(registry)

    return _endpoint


def build_platform_capability_endpoint() -> Callable[[], dict[str, Any]]:
    """Build a side-effect-free platform matrix endpoint."""

    def _endpoint() -> dict[str, Any]:
        return build_platform_capability_snapshot()

    return _endpoint


def build_orchestration_state_endpoint(
    *,
    orchestration_snapshot_builder: Callable[[], dict[str, Any]],
) -> Callable[[], dict[str, Any]]:
    def _endpoint() -> dict[str, Any]:
        return orchestration_snapshot_builder()

    return _endpoint


def build_health_endpoint(*, health_handler: Callable[[], Coroutine[Any, Any, Any]]) -> Callable[[], Coroutine[Any, Any, Any]]:
    async def _endpoint() -> Any:
        return await health_handler()

    return _endpoint


def build_readiness_endpoint(
    *,
    llm_health_provider: Callable[[], Coroutine[Any, Any, tuple[bool, str]]],
    tts_health_provider: Callable[[], Coroutine[Any, Any, tuple[bool, str]]],
    database_health_provider: Callable[[], Coroutine[Any, Any, tuple[bool, str]]],
    asr_health_provider: Callable[[], Coroutine[Any, Any, tuple[bool, str]]],
    ocr_health_provider: Callable[[], Coroutine[Any, Any, tuple[bool, str]]],
    memory_health_provider: Callable[[], Coroutine[Any, Any, tuple[bool, str]]],
    generation_manager_provider: Callable[[], Any],
    svc_client_provider: Callable[[], Any],
    onboarding_readiness: OnboardingReadiness | None = None,
) -> Callable[[], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint() -> dict[str, Any]:
        text_checks: dict[str, dict[str, Any]] | None = None
        if onboarding_readiness is not None:
            text_checks = await onboarding_readiness.check_text()
            llm_ok = all(item["status"] == "ready" for item in text_checks.values())
            llm_msg = next(
                (item["message"] for item in text_checks.values() if item["status"] != "ready"),
                text_checks["llm.model_chat"]["message"],
            )
        else:
            llm_ok, llm_msg = await llm_health_provider()
        tts_ok, tts_msg = await tts_health_provider()
        db_ok, db_msg = await database_health_provider()
        asr_ok, asr_msg = await asr_health_provider()
        ocr_ok, ocr_msg = await ocr_health_provider()
        memory_ok, memory_msg = await memory_health_provider()

        generation_ok = generation_manager_provider() is not None
        generation_msg = "Generation manager healthy" if generation_ok else "Generation manager not initialized"

        svc_client = svc_client_provider()
        svc_ok = svc_client is not None and bool(getattr(svc_client, "is_available", False))
        svc_msg = "SVC service healthy" if svc_ok else "SVC not available (optional)"

        checks: dict[str, dict[str, Any]] = {
            "backend_service": {"ok": True, "message": "Backend service is responding", "required": True},
            "generation_manager": {"ok": generation_ok, "message": generation_msg, "required": False},
            "llm": {"ok": bool(llm_ok), "message": llm_msg, "required": True},
            "tts": {"ok": bool(tts_ok), "message": tts_msg, "required": False},
            "database": {"ok": bool(db_ok), "message": db_msg, "required": False},
            "asr": {"ok": bool(asr_ok), "message": asr_msg, "required": False},
            "ocr": {"ok": bool(ocr_ok), "message": ocr_msg, "required": False},
            "memory": {"ok": bool(memory_ok), "message": memory_msg, "required": False},
            "svc": {"ok": bool(svc_ok), "message": svc_msg, "required": False},
        }

        if text_checks is not None:
            provider = text_checks["llm.provider"]
            model_chat = text_checks["llm.model_chat"]
            checks["llm_provider"] = {
                "ok": provider["status"] == "ready",
                "message": provider["message"],
                "required": True,
            }
            checks["llm_model_chat"] = {
                "ok": model_chat["status"] == "ready",
                "message": model_chat["message"],
                "required": True,
            }
            checks["llm"]["required"] = False

        return {
            "ready": all(item["ok"] for item in checks.values() if item["required"]),
            "readyForText": all(item["ok"] for item in checks.values() if item["required"]),
            "checks": checks,
        }

    return _endpoint


def build_permissions_state_endpoint(policy_engine: Any) -> Callable[[], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint() -> dict[str, Any]:
        return await asyncio.to_thread(
            lambda: {
                "remembered": policy_engine.get_remembered_decisions(),
                "audit": policy_engine.get_audit_log(200),
            }
        )

    return _endpoint


def build_revoke_permission_endpoint(policy_engine: Any) -> Callable[[str], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint(tool_name: str) -> dict[str, Any]:
        return await asyncio.to_thread(
            lambda: {
                "ok": policy_engine.revoke(tool_name, "socket"),
                "remembered": policy_engine.get_remembered_decisions(),
                "audit": policy_engine.get_audit_log(200),
            }
        )

    return _endpoint


def build_clear_permissions_endpoint(policy_engine: Any) -> Callable[[], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint() -> dict[str, Any]:
        return await asyncio.to_thread(
            lambda: {
                "ok": True,
                "cleared": policy_engine.clear(),
                "remembered": policy_engine.get_remembered_decisions(),
                "audit": policy_engine.get_audit_log(200),
            }
        )

    return _endpoint


def build_agent_trace_state_endpoint(trace_store: Any) -> Callable[[], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint() -> dict[str, Any]:
        return await asyncio.to_thread(trace_store.snapshot, 200)

    return _endpoint


def build_experience_metrics_endpoint(metrics_store: Any) -> Callable[[], dict[str, Any]]:
    def _endpoint() -> dict[str, Any]:
        return metrics_store.snapshot()

    return _endpoint


def build_system_status_endpoint(
    *,
    service_manager: Any,
    health_checker: Any,
    config_snapshot_provider: Callable[[], dict[str, Any]],
    memory_status_provider: Callable[[], Any],
) -> Callable[[], Coroutine[Any, Any, dict[str, Any]]]:
    async def _endpoint() -> dict[str, Any]:
        return await asyncio.to_thread(
            lambda: {
                "services": service_manager.get_status(),
                "health": health_checker.get_status(),
                "config": config_snapshot_provider(),
                "memory": (
                    memory_status.__dict__
                    if (memory_status := memory_status_provider())
                    else None
                ),
            }
        )

    return _endpoint
