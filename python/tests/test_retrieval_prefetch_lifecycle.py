from __future__ import annotations

import asyncio
from unittest.mock import Mock

import pytest

from modules.agent.context import AgentRequestContext
from modules.agent.context_prefetch import ContextPrefetchCoordinator
from modules.agent.context_stage import ContextStage


def test_failed_prefetch_falls_back_to_foreground_recall() -> None:
    pipeline = Mock()
    pipeline.recall.return_value = {"results": []}
    ctx = AgentRequestContext(sid="socket", session_id="session", messages=[])

    async def failed_prefetch(**_: object) -> None:
        raise RuntimeError("transient prefetch failure")

    asyncio.run(ContextStage()._recall(
        ctx, user_text="recall memory", retrieval_pipeline=pipeline,
        take_retrieval_prefetch=failed_prefetch, append_runtime_loop=lambda *_args, **_kwargs: None,
    ))
    pipeline.recall.assert_called_once()
    assert ctx.extra["retrieval_prefetch_hit"] is False
    assert "rag_error" not in ctx.extra


@pytest.mark.parametrize("supports_budget", [False, True])
def test_context_stage_preserves_legacy_prefetch_callbacks(supports_budget: bool) -> None:
    calls: list[object] = []
    pipeline = Mock()
    pipeline.recall.return_value = {"results": []}
    ctx = AgentRequestContext(sid="socket", session_id="session", messages=[])

    async def legacy(*, cache_key: str, final_query: str, workspace_id: str | None) -> None:
        calls.append((cache_key, final_query, workspace_id))

    async def budget(*, cache_key: str, final_query: str, workspace_id: str | None, context_budget_tokens: int) -> None:
        calls.append((cache_key, final_query, workspace_id, context_budget_tokens))

    asyncio.run(ContextStage()._recall(
        ctx, user_text="recall memory", retrieval_pipeline=pipeline,
        take_retrieval_prefetch=budget if supports_budget else legacy,
        append_runtime_loop=lambda *_args, **_kwargs: None,
    ))
    assert len(calls) == 1
    pipeline.recall.assert_called_once()
    assert "rag_error" not in ctx.extra


def test_actual_failed_prefetch_returns_a_cache_miss() -> None:
    async def run() -> None:
        pipeline = Mock()
        pipeline.recall.side_effect = RuntimeError("transient prefetch failure")
        coordinator = ContextPrefetchCoordinator(pipeline)
        coordinator.schedule_retrieval_prefetch(
            cache_key="socket", query="recall memory", session_id="session", workspace_id=None,
        )
        assert await coordinator.take_retrieval_prefetch(
            cache_key="socket", final_query="recall memory", session_id="session", workspace_id=None,
        ) is None
        assert not coordinator.retrieval_prefetch_tasks
        assert not coordinator.retrieval_prefetch_requests

    asyncio.run(run())


def test_timed_out_prefetch_releases_pending_request(monkeypatch: pytest.MonkeyPatch) -> None:
    async def run() -> None:
        coordinator = ContextPrefetchCoordinator(Mock())

        async def pending(*_args: object) -> None:
            await asyncio.Event().wait()

        monkeypatch.setattr(coordinator, "_run_retrieval_prefetch", pending)
        monkeypatch.setattr("modules.agent.context_prefetch.RETRIEVAL_PREFETCH_WAIT_SECONDS", 0.001)
        coordinator.schedule_retrieval_prefetch(
            cache_key="socket", query="recall memory", session_id="session", workspace_id=None,
        )
        task = coordinator.retrieval_prefetch_tasks["socket"]
        assert await coordinator.take_retrieval_prefetch(
            cache_key="socket", final_query="recall memory", session_id="session", workspace_id=None,
        ) is None
        await asyncio.sleep(0)
        assert task.cancelled()
        assert not coordinator.retrieval_prefetch_tasks
        assert not coordinator.retrieval_prefetch_requests
        assert not coordinator.retrieval_prefetch_cache

    asyncio.run(run())


@pytest.mark.parametrize("mismatch", ["session", "workspace", "query", "budget"])
def test_unrelated_pending_prefetch_does_not_wait(monkeypatch: pytest.MonkeyPatch, mismatch: str) -> None:
    async def run() -> None:
        coordinator = ContextPrefetchCoordinator(Mock())
        started = asyncio.Event()

        async def pending(*_args: object) -> None:
            started.set()
            await asyncio.Event().wait()

        monkeypatch.setattr(coordinator, "_run_retrieval_prefetch", pending)
        coordinator.schedule_retrieval_prefetch(
            cache_key="socket", query="recall memory", session_id="session", workspace_id="workspace",
        )
        await started.wait()
        wait = Mock(wraps=asyncio.wait_for)
        monkeypatch.setattr(asyncio, "wait_for", wait)
        result = await coordinator.take_retrieval_prefetch(
            cache_key="socket", final_query="different topic" if mismatch == "query" else "recall memory",
            session_id="other" if mismatch == "session" else "session",
            workspace_id="other" if mismatch == "workspace" else "workspace",
            context_budget_tokens=256 if mismatch == "budget" else 1200,
        )
        assert result is None
        wait.assert_not_called()
        assert not coordinator.retrieval_prefetch_tasks

    asyncio.run(run())


def test_prefetch_cache_is_bound_to_session_and_replaced_on_schedule() -> None:
    async def run() -> None:
        pipeline = Mock()
        pipeline.recall.return_value = {"results": [{"doc": {"id": "memory"}}]}
        coordinator = ContextPrefetchCoordinator(pipeline)
        for requested_session, expected_hit in [("session", True), ("other", False)]:
            coordinator.schedule_retrieval_prefetch(
                cache_key="socket", query="recall memory", session_id="session", workspace_id=None,
            )
            await coordinator.retrieval_prefetch_tasks["socket"]
            result = await coordinator.take_retrieval_prefetch(
                cache_key="socket", final_query="recall memory", session_id=requested_session, workspace_id=None,
            )
            assert (result is not None) is expected_hit
        coordinator.retrieval_prefetch_cache["socket"] = {"old": True}
        coordinator.schedule_retrieval_prefetch(
            cache_key="socket", query="recall memory", session_id="session", workspace_id=None,
        )
        assert "socket" not in coordinator.retrieval_prefetch_cache
        coordinator.cancel_retrieval_prefetch("socket")

    asyncio.run(run())


@pytest.mark.parametrize("cancel_foreground", [False, True])
def test_prefetch_cancellation_preserves_foreground_ownership(monkeypatch: pytest.MonkeyPatch, cancel_foreground: bool) -> None:
    async def run() -> None:
        coordinator = ContextPrefetchCoordinator(Mock())
        started = asyncio.Event()

        async def pending(*_args: object) -> None:
            started.set()
            await asyncio.Event().wait()

        monkeypatch.setattr(coordinator, "_run_retrieval_prefetch", pending)
        coordinator.schedule_retrieval_prefetch(
            cache_key="socket", query="recall memory", session_id="session", workspace_id=None,
        )
        await started.wait()
        foreground = asyncio.create_task(coordinator.take_retrieval_prefetch(
            cache_key="socket", final_query="recall memory", session_id="session", workspace_id=None,
        ))
        await asyncio.sleep(0)
        if cancel_foreground:
            foreground.cancel()
            with pytest.raises(asyncio.CancelledError):
                await foreground
            coordinator.cancel_retrieval_prefetch("socket")
        else:
            coordinator.cancel_retrieval_prefetch("socket")
            assert await foreground is None

    asyncio.run(run())
