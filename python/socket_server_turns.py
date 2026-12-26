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


class SocketTurnLifecycleMixin:
    def _active_turn_service(self):
        """Return the turn service only while it targets the active pipeline."""
        service = self.turn_service
        runner = getattr(getattr(service, "ports", None), "run", None)
        owner = getattr(runner, "__self__", None)
        return service if service is not None and owner is self.agent_pipeline else None

    def _semantic_turn_service(self):
        service = self._active_turn_service()
        if service is None and not self._allow_legacy_turn_pipeline:
            raise RuntimeError("TurnService is required for semantic socket execution")
        return service

    def _bind_generation_to_sid(self, sid: str, generation: object) -> None:
        session_id = _as_text(getattr(generation, "session_id", ""))
        if session_id:
            self._sid_generation_sessions.setdefault(sid, set()).add(session_id)

    def _generation_is_current(self, generation: object) -> bool:
        manager = self.generation_mgr
        cancel_signal = getattr(generation, "cancel", None)
        return bool(
            manager is not None
            and not bool(getattr(generation, "invalidated", False))
            and not (cancel_signal is not None and bool(cancel_signal.is_set()))
            and manager.get(_as_text(getattr(generation, "session_id", ""))) is generation
        )
