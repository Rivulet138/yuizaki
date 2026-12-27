from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

from modules.system.stream_drafts import StreamDraftService
from modules.system.stream_runtime import StreamRuntime


class FakeTurnService:
    def __init__(self) -> None:
        self.calls = 0
        self.contexts: list[object] = []

    def build_context(self, _trigger: str, request: object) -> SimpleNamespace:
        self.request = request
        return SimpleNamespace(
            extra=dict(getattr(request, "extra", {})),
            workspace_id=getattr(request, "workspace_id", None),
            session_id=getattr(request, "session_id", ""),
            turn_id=getattr(request, "turn_id", None),
        )

    async def execute_context(self, _trigger: str, context: object) -> SimpleNamespace:
        self.calls += 1
        self.contexts.append(context)
        return SimpleNamespace(
            context=SimpleNamespace(turn_id="turn:stream-draft"),
            result=SimpleNamespace(reply="欢迎来到直播间！", outcome="completed", failure=None),
        )


class BlockingTurnService(FakeTurnService):
    def __init__(self) -> None:
        super().__init__()
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.active = 0
        self.max_active = 0

    async def execute_context(self, _trigger: str, context: object) -> SimpleNamespace:
        self.calls += 1
        self.contexts.append(context)
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        self.started.set()
        try:
            await self.release.wait()
        finally:
            self.active -= 1
        return SimpleNamespace(
            context=SimpleNamespace(turn_id="turn:stream-draft"),
            result=SimpleNamespace(reply="欢迎来到直播间！", outcome="completed", failure=None),
        )


def _service(tmp_path: Path) -> tuple[StreamRuntime, FakeTurnService, StreamDraftService]:
    stream = StreamRuntime(events_path=tmp_path / "stream_events.json")
    turn_service = FakeTurnService()
    host = SimpleNamespace(
        llm_client=object(),
        generation_mgr=object(),
        runtime=SimpleNamespace(
            tool_registry=object(),
            tool_executor=object(),
            step_executor=object(),
            scheduler=object(),
            trace_store=object(),
            plugin_manager=object(),
        ),
    )
    service = StreamDraftService(
        stream_runtime=stream,
        turn_service_provider=lambda: turn_service,
        runtime_provider=lambda: host,
        active_workspace_id_provider=lambda: "default",
        db_repo_provider=lambda: None,
        relationship_history_provider=list,
        relationship_summary_provider=dict,
        drafts_path=tmp_path / "stream_drafts.json",
    )
    return stream, turn_service, service


def _blocking_service(tmp_path: Path) -> tuple[StreamRuntime, BlockingTurnService, StreamDraftService]:
    stream = StreamRuntime(events_path=tmp_path / "stream_events.json")
    turn_service = BlockingTurnService()
    host = SimpleNamespace(
        llm_client=object(),
        generation_mgr=object(),
        runtime=SimpleNamespace(
            tool_registry=object(),
            tool_executor=object(),
            step_executor=object(),
            scheduler=object(),
            trace_store=object(),
            plugin_manager=object(),
        ),
    )
    service = StreamDraftService(
        stream_runtime=stream,
        turn_service_provider=lambda: turn_service,
        runtime_provider=lambda: host,
        active_workspace_id_provider=lambda: "default",
        db_repo_provider=lambda: None,
        relationship_history_provider=list,
        relationship_summary_provider=dict,
        drafts_path=tmp_path / "stream_drafts.json",
    )
    return stream, turn_service, service
