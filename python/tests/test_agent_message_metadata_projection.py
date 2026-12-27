from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from modules.agent.runtime import create_agent_runtime


class _IdempotentMessageRepository:
    def __init__(self) -> None:
        self.saved: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
        self.calls: list[dict[str, Any]] = []

    def save_message_pair(
        self,
        session_id: str,
        user_content: str,
        assistant_content: str,
        **kwargs: Any,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        self.calls.append({"session_id": session_id, "user": user_content, "assistant": assistant_content, **kwargs})
        key = str(kwargs["turn_idempotency_key"])
        if key not in self.saved:
            self.saved[key] = (
                {"id": 41, "role": "user", "content": user_content},
                {
                    "id": 42,
                    "role": "assistant",
                    "content": assistant_content,
                    "agentSteps": kwargs["tool_trace"] or [],
                    "memorySources": kwargs["memory_trace"] or [],
                },
            )
        return self.saved[key]


@pytest.mark.asyncio
@pytest.mark.parametrize("trigger", ["http", "socket", "voice"])
async def test_real_runtime_chat_projection_persists_visible_metadata_and_replay_ids(
    tmp_path, monkeypatch, trigger: str
) -> None:
    monkeypatch.setenv("YUIZAKI_DATA_DIR", str(tmp_path / "data"))
    runtime = create_agent_runtime(schedule_context_factory=lambda _context: None)
    projection = next(
        item for item in runtime.turn_outbox_dispatcher.projections
        if item.name == "chat.exchange"
    )
    repository = _IdempotentMessageRepository()
    context = SimpleNamespace(workspace_id="workspace:test", extra={"db_repo": repository})
    event = {
        "idempotency_key": "commit:metadata-replay",
        "payload": {
            "trigger": trigger,
            "workspace_id": "workspace:test",
            "session_id": "session:test",
            "model": "test-model",
            "messages": [{"role": "user", "content": "Summarize preferences"}],
            "reply": "Noted.",
            "action_envelope": {
                "actions": [
                    {
                        "type": "tool_trace",
                        "payload": [{
                            "step_results": [
                                {"step_id": "step-1", "tool": "search", "title": "Search sources", "success": True},
                                {"step_id": "step-2", "tool": "summarize", "success": False, "error": "timeout"},
                            ]
                        }],
                    },
                    {
                        "type": "memory_trace",
                        "payload": [{"id": "current-memory", "text": "Current memory", "layer": "profile", "score": 0.9}],
                    },
                    {
                        "type": "memory_citation",
                        "payload": [{"id": "legacy-memory", "text": "Historical memory", "source": "history", "score": 0.7}],
                    },
                ]
            },
        },
    }

    await projection.handler(event, context)
    first_ids = dict(context.extra["projected_message_ids"])
    await projection.handler(event, context)

    assert first_ids == {"user_message_id": 41, "assistant_message_id": 42}
    assert context.extra["projected_message_ids"] == first_ids
    assert len(repository.saved) == 1
    assert len(repository.calls) == 2
    assert repository.calls[0]["turn_idempotency_key"] == repository.calls[1]["turn_idempotency_key"] == "commit:metadata-replay"
    _, assistant = repository.saved["commit:metadata-replay"]
    assert assistant["agentSteps"] == [
        {"id": "step-1", "title": "Search sources", "status": "completed", "tool": "search"},
        {"id": "step-2", "title": "summarize", "status": "failed", "tool": "summarize", "error": "timeout"},
    ]
    assert assistant["memorySources"] == [
        {"id": "current-memory", "text": "Current memory", "layer": "profile", "score": 0.9},
        {"id": "legacy-memory", "text": "Historical memory", "source": "history", "score": 0.7},
    ]
