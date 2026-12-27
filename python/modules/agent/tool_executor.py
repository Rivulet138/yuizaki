from __future__ import annotations

import asyncio
import inspect
import logging
import time
import uuid
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

from .companion_events import CompanionJobEventLog
from .models import RuntimeLoopRecord
from .perception import redact_sensitive_payload
from .permission_receipt import build_permission_receipt
from .policy_engine import PolicyEngine
from .tool_execution_cancellation import await_noninterruptible, await_with_cancellation
from .tool_execution_flow import ToolExecutionFlowMixin
from .tool_job_projection import append_tool_job_event, bounded_result_summary
from .tool_policy_adapter import evaluate_policy, preview_policy
from .tool_recheck_service import ToolRecheckService
from .tool_registry import ToolRegistry, _mint_execution_permit, tool_may_change_state
from .tool_relationship_projection import project_tool_success_to_relationship
from .tool_result import ToolResultEnvelope
from .tool_result_verification import verify_tool_result
from .tool_retry_authorization import validate_retry_request

PermissionRequestCallback = Any
logger = logging.getLogger(__name__)




class ToolExecutor(ToolExecutionFlowMixin):
    def __init__(
        self,
        registry: ToolRegistry,
        policy_engine: PolicyEngine | None = None,
        outcome_observer: Callable[[bool], None] | None = None,
        job_event_log: CompanionJobEventLog | None = None,
    ) -> None:
        self.registry = registry
        self.policy_engine = policy_engine or PolicyEngine()
        self.outcome_observer = outcome_observer
        self.job_event_log = job_event_log
        self.recheck_service = ToolRecheckService(
            registry=registry, job_event_log=job_event_log, invoke_observer=self._invoke_observer,
        )

    @staticmethod
    def _cancelled(signal: Any) -> bool:
        if signal is None:
            return False
        try:
            return bool(signal.is_set()) if hasattr(signal, "is_set") else bool(signal()) if callable(signal) else bool(signal)
        except Exception:  # noqa: BLE001 - a broken cancellation signal fails closed
            # A broken cancellation signal must fail closed.
            return True

    async def recheck(
        self,
        tool_name: str,
        args: dict[str, Any],
        *,
        ctx: Any,
        request_id: str,
        run_id: str | None = None,
        job_id: str | None = None,
        source: str = "desktop",
    ) -> dict[str, Any]:
        return await self.recheck_service.recheck(
            tool_name, args, ctx=ctx, request_id=request_id,
            run_id=run_id, job_id=job_id, source=source,
        )

    def _validate_retry_request(
        self,
        *,
        tool_name: str,
        args: dict[str, Any],
        ctx: Any,
        request_id: str,
        run_id: str | None,
        job_id: str | None,
    ) -> tuple[dict[str, Any] | None, str | None]:
        del request_id
        return validate_retry_request(
            registry=self.registry,
            job_event_log=self.job_event_log,
            tool_name=tool_name,
            args=args,
            ctx=ctx,
            run_id=run_id,
            job_id=job_id,
        )


    def _finish(self, outcome: ToolResultEnvelope) -> ToolResultEnvelope:
        self._observe(bool(outcome.success))
        return outcome

    @staticmethod
    async def _invoke_observer(callback: Callable[..., Any], *args: Any) -> Any:
        if inspect.iscoroutinefunction(callback):
            return await callback(*args)
        result = await asyncio.to_thread(callback, *args)
        return await result if inspect.isawaitable(result) else result

    def _observe(self, success: bool) -> None:
        if self.outcome_observer is None:
            return
        try:
            self.outcome_observer(success)
        except Exception:  # noqa: BLE001 - metrics observers cannot affect execution
            return

    def _evaluate_policy(
        self,
        tool: Any,
        *,
        request_id: str | None,
        permission_scope: str | None,
        parameters: dict[str, Any],
        force_confirm: bool,
    ) -> Any:
        return evaluate_policy(
            self.policy_engine,
            tool,
            request_id=request_id,
            permission_scope=permission_scope,
            parameters=parameters,
            force_confirm=force_confirm,
        )

    def preview_policy(
        self,
        tool_name: str,
        args: dict[str, Any],
        *,
        ctx: Any = None,
        force_confirmation: bool = False,
    ) -> Any:
        """Evaluate an explicit tool step without audit, receipt, or pending state."""

        return preview_policy(
            self.registry,
            self.policy_engine,
            tool_name,
            args,
            ctx=ctx,
            force_confirmation=force_confirmation,
        )

    async def _verify_result(
        self,
        *,
        tool: Any,
        args: dict[str, Any],
        result: ToolResultEnvelope,
        ctx: Any,
        cancellation_signal: Any,
        state_changing: bool,
    ) -> dict[str, Any]:
        return await verify_tool_result(
            tool=tool,
            args=args,
            result=result,
            ctx=ctx,
            cancellation_signal=cancellation_signal,
            state_changing=state_changing,
            invoke_observer=self._invoke_observer,
            is_cancelled=self._cancelled,
            logger=logger,
        )


