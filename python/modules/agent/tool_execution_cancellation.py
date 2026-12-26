"""Cancellation-aware await primitives used by tool execution."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any


async def _wait_for_cancellation(signal: Any, is_cancelled: Callable[[Any], bool]) -> None:
    if isinstance(signal, asyncio.Event):
        await signal.wait()
        return
    while not is_cancelled(signal):
        await asyncio.sleep(0.02)


async def await_with_cancellation(
    awaitable: Any,
    signal: Any,
    is_cancelled: Callable[[Any], bool],
) -> tuple[Any, bool]:
    task = asyncio.ensure_future(awaitable)
    if signal is None:
        return await task, False
    if is_cancelled(signal):
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return None, True

    cancellation_task = asyncio.create_task(_wait_for_cancellation(signal, is_cancelled))
    try:
        done, _ = await asyncio.wait(
            {task, cancellation_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        if cancellation_task in done and is_cancelled(signal):
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            return None, True
        return await task, False
    except asyncio.CancelledError:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        raise
    finally:
        cancellation_task.cancel()
        await asyncio.gather(cancellation_task, return_exceptions=True)


async def await_noninterruptible(awaitable: Any) -> tuple[Any, bool]:
    """Wait for a synchronous worker's real terminal state after caller cancel."""
    task = asyncio.ensure_future(awaitable)
    try:
        return await asyncio.shield(task), False
    except asyncio.CancelledError:
        outcome = await asyncio.gather(task, return_exceptions=True)
        result = outcome[0]
        if isinstance(result, BaseException):
            raise result
        return result, True
