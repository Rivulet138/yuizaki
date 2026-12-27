from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from modules.agent import AgentRuntime, PerceptionConsentAuthority, create_agent_runtime
from modules.agent.agent_trace_store import AgentTraceStore
from modules.agent.companion_events import CompanionJobEventLog
from modules.agent.mcp_manager import MCPManager
from modules.agent.pipeline import AgentPipeline
from modules.agent.policy_engine import PolicyEngine
from modules.agent.schedule_store import ScheduleStore
from modules.agent.scheduler import AgentScheduler
from modules.agent.step_executor import StepExecutor
from modules.agent.tool_executor import ToolExecutor
from modules.agent.tool_registry import ToolRegistry
from modules.agent_plugins.manager import PluginManager
from modules.system.experience_metrics import ExperienceMetricsStore
from socket_server_perception import (
    PerceptionCollector,
    PermissionChecker,
    create_socket_perception_registry,
)


@dataclass(frozen=True)
class BootstrapDependencies:
    """Callbacks supplied by one ``DesktopPetSocketServer`` instance."""

    schedule_context_factory: Callable[[Any], Any]
    schedule_workspace_id_provider: Callable[[], str]
    schedule_interruption_epoch_provider: Callable[[], int]
    permission_checker: PermissionChecker
    collect_authorized_screenshot: PerceptionCollector
    collect_authorized_ocr: PerceptionCollector


@dataclass
class BootstrapResult:
    """Socket-owned runtime services and the public runtime component mapping."""

    runtime: AgentRuntime
    experience_metrics: ExperienceMetricsStore
    job_events: CompanionJobEventLog
    perception_consent_authority: PerceptionConsentAuthority
    tool_registry: ToolRegistry
    mcp_manager: MCPManager
    policy_engine: PolicyEngine
    tool_executor: ToolExecutor
    step_executor: StepExecutor
    agent_pipeline: AgentPipeline
    turn_service: Any
    trace_store: AgentTraceStore
    plugin_manager: PluginManager
    schedule_store: ScheduleStore
    scheduler: AgentScheduler


def bootstrap_socket_runtime(dependencies: BootstrapDependencies) -> BootstrapResult:
    """Build one isolated socket runtime graph from server-owned callbacks."""
    experience_metrics = ExperienceMetricsStore()
    job_events = CompanionJobEventLog()
    perception_consent_authority = PerceptionConsentAuthority()
    perception_registry = create_socket_perception_registry(
        permission_checker=dependencies.permission_checker,
        collect_authorized_screenshot=dependencies.collect_authorized_screenshot,
        collect_authorized_ocr=dependencies.collect_authorized_ocr,
    )
    runtime = create_agent_runtime(
        schedule_context_factory=dependencies.schedule_context_factory,
        schedule_workspace_id_provider=dependencies.schedule_workspace_id_provider,
        schedule_interruption_epoch_provider=dependencies.schedule_interruption_epoch_provider,
        tool_outcome_observer=experience_metrics.record_tool_outcome,
        job_event_log=job_events,
        perception_registry=perception_registry,
    )
    tool_executor = runtime.tool_executor
    tool_executor.job_event_log = job_events
    return BootstrapResult(
        runtime=runtime,
        experience_metrics=experience_metrics,
        job_events=job_events,
        perception_consent_authority=perception_consent_authority,
        tool_registry=runtime.tool_registry,
        mcp_manager=runtime.mcp_manager,
        policy_engine=runtime.policy_engine,
        tool_executor=tool_executor,
        step_executor=runtime.step_executor,
        agent_pipeline=runtime.agent_pipeline,
        turn_service=runtime.turn_service,
        trace_store=runtime.trace_store,
        plugin_manager=runtime.plugin_manager,
        schedule_store=runtime.schedule_store,
        scheduler=runtime.scheduler,
    )
