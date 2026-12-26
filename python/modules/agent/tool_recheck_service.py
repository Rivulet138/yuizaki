from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Callable
from typing import Any

from .companion_events import CompanionJobEventLog
from .perception import redact_sensitive_payload
from .result_verifier import build_result_verification, normalize_verification_status
from .tool_registry import ToolRegistry

logger = logging.getLogger(__name__)
_RESULT_SUMMARY_LIMIT = 360


def _bounded_result_summary(content: Any) -> str:
    text = str(content or "").strip()
    text = re.sub(r"\s+", " ", text)
    if len(text) <= _RESULT_SUMMARY_LIMIT:
        return text
    return f"{text[:_RESULT_SUMMARY_LIMIT - 3].rstrip()}..."


class ToolRecheckService:
    """Perform side-effect-free status probes for completed tool jobs."""

    def __init__(
        self,
        *,
        registry: ToolRegistry,
        job_event_log: CompanionJobEventLog | None,
        invoke_observer: Callable[..., Any],
    ) -> None:
        self.registry = registry
        self.job_event_log = job_event_log
        self.invoke_observer = invoke_observer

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
        """Run a side-effect-free status probe for a completed job.

        A recheck is deliberately opt-in per tool.  It never calls the primary
        handler and therefore cannot repeat a desktop write or external send.
        The resulting evidence is appended to the original job when possible.
        """
        log = self.job_event_log
        if log is None and ctx is not None:
            log = getattr(ctx, "extra", {}).get("job_event_log")
        workspace_id = str(
            getattr(ctx, "workspace_id", None)
            or (getattr(ctx, "extra", {}).get("active_workspace_id") if ctx is not None else None)
            or "default"
        )
        if log is None or not job_id:
            return {"status": "unavailable", "reason": "job_not_available"}
        latest = log.latest(job_id, workspace_id)
        if latest is None:
            return {"status": "unavailable", "reason": "job_not_found"}
        latest_data = dict(latest.get("data") or {})
        original_tool = str(latest_data.get("toolName") or "")
        original_args = latest_data.get("args")
        latest_status = str(latest.get("status") or "")
        latest_effect_outcome = str(latest_data.get("effectOutcome") or "")
        recheckable_terminal = latest_status == "completed" or (
            latest_status in {"failed", "cancelled", "interrupted", "unknown_effect"}
            and latest_effect_outcome == "unknown_effect"
        )
        if (
            not recheckable_terminal
            or latest_data.get("recheckAvailable") is not True
            or original_tool != tool_name
            or not isinstance(original_args, dict)
            or original_args != args
            or str(latest.get("requestId") or "") != request_id
            or (run_id is not None and str(latest.get("runId") or "") != run_id)
        ):
            return {"status": "unavailable", "reason": "job_identity_mismatch"}
        tool = self.registry.get(original_tool)
        if tool is None:
            return {"status": "unavailable", "reason": "unknown_tool"}
        probe = getattr(tool, "recheck_handler", None)
        if probe is None:
            return {"status": "unavailable", "reason": "probe_not_available"}
        started_at = time.perf_counter()
        failed_reason: str | None = None
        try:
            result = await asyncio.wait_for(
                self.invoke_observer(probe, original_args, ctx),
                timeout=tool.verification_timeout_seconds,
            )
            status = "verified" if result is True else "unverified"
            evidence: list[str] = []
            if isinstance(result, dict):
                status = normalize_verification_status(result.get("status") or status)
                raw_evidence = result.get("evidence")
                values = raw_evidence if isinstance(raw_evidence, list) else [raw_evidence]
                evidence = [
                    _bounded_result_summary(redact_sensitive_payload(item))
                    for item in values if item is not None and str(item).strip()
                ][:6]
            verification_contract = build_result_verification(
                target=tool_name,
                parameters=original_args,
                raw={"status": status, "evidence": evidence},
                retryability=status in {"unverified", "error"},
                unknown_effect=(latest_effect_outcome == "unknown_effect" and status != "verified"),
            )
            resolved_effect_outcome = (
                "known_success"
                if status == "verified"
                else latest_effect_outcome or "verification_pending"
            )
            payload = {
                "verificationStatus": status,
                "verificationEvidence": evidence,
                "recheck": True,
                "recheckAvailable": True,
                "durationMs": round((time.perf_counter() - started_at) * 1000),
                "effectOutcome": resolved_effect_outcome,
                **verification_contract.to_event_data(),
            }
        except TimeoutError:
            status = "error"
            evidence = []
            failed_reason = "status_probe_timeout"
            verification_contract = build_result_verification(
                target=tool_name, parameters=original_args, raw=None,
                default_status="error", retryability=True,
            )
            payload = {
                "verificationStatus": "error",
                "recheck": True,
                "recheckAvailable": True,
                "durationMs": round((time.perf_counter() - started_at) * 1000),
                "recheckError": "status_probe_timeout",
                **verification_contract.to_event_data(),
            }
        except Exception as exc:  # noqa: BLE001 - probe failure is user-visible, not a transport crash
            logger.debug("Tool recheck failed for %s: %s", tool_name, exc)
            status = "error"
            evidence = []
            failed_reason = "status_probe_failed"
            verification_contract = build_result_verification(
                target=tool_name, parameters=original_args, raw=None,
                default_status="error", retryability=True,
            )
            payload = {
                "verificationStatus": "error",
                "recheck": True,
                "recheckAvailable": True,
                "durationMs": round((time.perf_counter() - started_at) * 1000),
                "recheckError": "status_probe_failed",
                **verification_contract.to_event_data(),
            }
        log.append_recheck(
            job_id=job_id,
            workspace_id=workspace_id,
            timestamp=time.time(),
            data={"toolName": original_tool, "progress": 1.0, **payload},
        )
        response = {"status": status, "evidence": evidence, "durationMs": payload["durationMs"]}
        if failed_reason:
            response["reason"] = failed_reason
        return response

