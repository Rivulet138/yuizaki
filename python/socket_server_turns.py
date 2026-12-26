from __future__ import annotations

from modules.agent.context import AgentPipelineResult
from socket_server_payloads import _as_text

JsonDict = dict[str, object]


def build_turn_commit_fields(
    commit: object | None,
    result: AgentPipelineResult | None = None,
) -> JsonDict:
    """Build the transport metadata for a committed or legacy turn."""
    if commit is None:
        fields: JsonDict = {"turn_stage": "legacy"}
    else:
        fields = {
            "idempotency_key": _as_text(getattr(commit, "idempotency_key", "")),
            "semantic_fingerprint": _as_text(getattr(commit, "semantic_fingerprint", "")),
            "turn_stage": "committed",
            "outcome": _as_text(getattr(commit, "outcome", "completed"), "completed"),
            "retryable": bool(getattr(commit, "retryable", False)),
            "replayed": bool(getattr(commit, "replayed", False)),
            "projection_pending": bool(getattr(commit, "projection_pending", False)),
            "configured_budget": dict(getattr(commit, "configured_budget", {}) or {}),
            "consumed_usage": dict(getattr(commit, "consumed_usage", {}) or {}),
        }
    resolved_result = result or getattr(commit, "result", None)
    failure = getattr(resolved_result, "failure", None)
    recovery = getattr(resolved_result, "recovery", None)
    if isinstance(failure, dict):
        fields["failure"] = dict(failure)
    if isinstance(recovery, dict):
        fields["recovery"] = dict(recovery)
    return fields
