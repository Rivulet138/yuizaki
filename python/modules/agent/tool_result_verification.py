from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from .perception import redact_sensitive_payload
from .result_verifier import build_result_verification, normalize_verification_status
from .tool_execution_cancellation import await_with_cancellation
from .tool_job_projection import bounded_result_summary
from .tool_result import ToolResultEnvelope


async def verify_tool_result(
    *,
    tool: Any,
    args: dict[str, Any],
    result: ToolResultEnvelope,
    ctx: Any,
    cancellation_signal: Any,
    state_changing: bool,
    invoke_observer: Callable[..., Any],
    is_cancelled: Callable[[Any], bool],
    logger: Any,
) -> dict[str, Any]:
    verification_data: dict[str, Any] = {}
    verifier = getattr(tool, "postcondition_verifier", None)
    if state_changing and verifier is None:
        # Every state-changing job exposes an explicit verification state,
        # even when the integration has no side-effect-free probe yet.
        verification_data.update(build_result_verification(
            target=tool.name,
            parameters=args,
            raw=None,
            retryability=True,
            unknown_effect=result.outcome == "unknown_effect",
        ).to_event_data())
    if verifier is not None:
        try:
            verification, verification_cancelled = await await_with_cancellation(
                asyncio.wait_for(
                    invoke_observer(verifier, args, result, ctx),
                    timeout=tool.verification_timeout_seconds,
                ),
                cancellation_signal,
                is_cancelled,
            )
            if verification_cancelled:
                verification_data = {
                    "verificationStatus": "cancelled",
                    "verificationError": "verification_cancelled",
                }
                verification = None
            if isinstance(verification, dict):
                status = normalize_verification_status(
                    verification.get("status") or "unverified"
                )
                evidence = verification.get("evidence")
                verification_data["verificationStatus"] = status
                if isinstance(evidence, list):
                    verification_data["verificationEvidence"] = [
                        bounded_result_summary(redact_sensitive_payload(item))
                        for item in evidence if str(item).strip()
                    ][:6]
                elif evidence:
                    verification_data["verificationEvidence"] = [
                        bounded_result_summary(redact_sensitive_payload(evidence))
                    ]
                verification_contract = build_result_verification(
                    target=tool.name,
                    parameters=args,
                    raw={
                        "status": status,
                        "evidence": verification_data.get("verificationEvidence", []),
                    },
                    retryability=status in {"unverified", "error"},
                    unknown_effect=result.outcome == "unknown_effect",
                )
                verification_data.update(verification_contract.to_event_data())
            elif not verification_data:
                verification_contract = build_result_verification(
                    target=tool.name,
                    parameters=args,
                    raw=verification,
                    unknown_effect=result.outcome == "unknown_effect",
                )
                verification_data.update(verification_contract.to_event_data())
        except TimeoutError:
            verification_data = {
                "verificationStatus": "error",
                "verificationError": "verification_timeout",
            }
            verification_data.update(build_result_verification(
                target=tool.name, parameters=args, raw=None,
                default_status="error", retryability=True,
                unknown_effect=result.outcome == "unknown_effect",
            ).to_event_data())
        except asyncio.CancelledError:
            # The primary handler has already reached a known terminal
            # result. Cancelling its optional observation must not erase
            # that result or leave the user-visible job running forever.
            verification_data = {
                "verificationStatus": "cancelled",
                "verificationError": "verification_cancelled",
            }
            verification_data.update(build_result_verification(
                target=tool.name, parameters=args, raw="cancelled",
                default_status="cancelled", retryability=False,
                unknown_effect=result.outcome == "unknown_effect",
            ).to_event_data())
        except Exception as exc:  # noqa: BLE001 - verification must not break a completed action
            logger.debug("Tool postcondition verification failed for %s: %s", tool.name, exc)
            verification_data = {"verificationStatus": "error"}
            verification_data.update(build_result_verification(
                target=tool.name, parameters=args, raw=None,
                default_status="error", retryability=True,
                unknown_effect=result.outcome == "unknown_effect",
            ).to_event_data())
    return verification_data
