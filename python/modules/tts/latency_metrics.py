"""Thread-safe bounded TTS latency samples and summary projections."""
from __future__ import annotations

import threading
from collections import deque
from typing import Any

from modules.system.experience_metrics import percentile


_LATENCY_LOCK = threading.Lock()
_LOAD_LATENCY_SAMPLES: dict[str, deque[float]] = {
    "total": deque(maxlen=64),
    "queue": deque(maxlen=64),
    "model": deque(maxlen=64),
}
_WARMUP_LATENCY_SAMPLES: dict[str, deque[float]] = {
    "total": deque(maxlen=64),
    "queue": deque(maxlen=64),
    "inference": deque(maxlen=64),
}
_READY_WAIT_LATENCY_SAMPLES: dict[str, deque[float]] = {
    "total": deque(maxlen=64),
}
_GENERATION_LATENCY_SAMPLES: dict[str, deque[float]] = {
    "total": deque(maxlen=64),
}
_CANCEL_LATENCY_SAMPLES: dict[str, deque[float]] = {
    "total": deque(maxlen=64),
}


def _record_latency(
    target: dict[str, deque[float]],
    **values: float | None,
) -> None:
    with _LATENCY_LOCK:
        for key, value in values.items():
            if value is not None:
                target[key].append(value)


def _latency_summary(
    target: dict[str, deque[float]],
) -> dict[str, dict[str, float | int | None]]:
    with _LATENCY_LOCK:
        samples = {key: list(values) for key, values in target.items()}
    return {
        key: {
            "samples": len(values),
            "latest_ms": _round_ms(values[-1]) if values else None,
            "p50_ms": percentile(values, 0.5),
            "p95_ms": percentile(values, 0.95),
        }
        for key, values in samples.items()
    }


def _round_ms(value: float | None) -> float | None:
    return None if value is None else round(value, 1)

