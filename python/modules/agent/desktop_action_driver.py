"""Serialize native driver transactions and fence stopped or timed-out actions."""

from __future__ import annotations

import queue
import threading
import time
from collections.abc import Callable
from contextlib import AbstractContextManager

from .desktop_action_adapters import DesktopActionError, DesktopActionStopFence


def _normalize_adapter_error(value: object) -> DesktopActionError:
    if isinstance(value, DesktopActionError):
        return DesktopActionError(
            value.code,
            "native desktop operation was rejected",
            category=value.category or "adapter_rejection",
        )
    return DesktopActionError(
        "DA_ADAPTER_FAILURE",
        "native desktop adapter failed",
        category="adapter_error",
    )


def run_native_driver(
    callback: Callable[[], object],
    *,
    fence: DesktopActionStopFence,
    effect_possible: bool,
    driver_lock: AbstractContextManager[object],
    timeout_seconds: float,
    latch_outcome_unknown: Callable[[], None],
) -> object:
    """Run one complete driver transaction on the serialized host lane."""
    results: queue.Queue[tuple[bool, object]] = queue.Queue(maxsize=1)

    def run() -> None:
        try:
            with driver_lock:
                fence.raise_if_stopped()
                value = callback()
                fence.raise_if_stopped()
            results.put((True, value), block=False)
        except Exception as exc:  # noqa: BLE001 - adapter boundary normalizes all failures
            try:
                results.put((False, exc), block=False)
            except queue.Full:
                pass

    thread = threading.Thread(target=run, name="desktop-native-driver", daemon=True)
    thread.start()
    deadline = time.monotonic() + timeout_seconds
    while thread.is_alive():
        fence.raise_if_stopped()
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            if effect_possible:
                latch_outcome_unknown()
                raise DesktopActionError(
                    "DA_OUTCOME_UNKNOWN",
                    "desktop action timed out after a possible native effect",
                )
            raise DesktopActionError("DA_ACTION_TIMEOUT", "desktop discovery timed out")
        thread.join(min(0.02, remaining))
    fence.raise_if_stopped()
    try:
        succeeded, value = results.get_nowait()
    except queue.Empty as exc:
        raise DesktopActionError("DA_ADAPTER_FAILURE", "native driver returned no result") from exc
    if not succeeded:
        raise _normalize_adapter_error(value)
    return value
