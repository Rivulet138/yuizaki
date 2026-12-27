from __future__ import annotations

import math
from typing import Any


def normalize_visible_message_metadata(
    action_envelope: Any,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return bounded-shape tool and memory metadata suitable for chat records."""
    tool_steps: list[dict[str, Any]] = []
    memory_sources: list[dict[str, Any]] = []
    if not isinstance(action_envelope, dict):
        return tool_steps, memory_sources
    actions = action_envelope.get("actions")
    if not isinstance(actions, list):
        return tool_steps, memory_sources

    for action in actions:
        if not isinstance(action, dict) or not isinstance(action.get("payload"), list):
            continue
        payload = action["payload"]
        if action.get("type") == "tool_trace":
            raw_steps: list[Any] = []
            for entry in payload:
                if not isinstance(entry, dict):
                    continue
                nested_steps = entry.get("step_results")
                if isinstance(nested_steps, list):
                    raw_steps.extend(nested_steps)
                elif entry.get("title") or entry.get("tool") or entry.get("name"):
                    raw_steps.append(entry)
            for index, step in enumerate(raw_steps):
                if not isinstance(step, dict):
                    continue
                tool = str(step.get("tool") or step.get("name") or "").strip()
                title = str(
                    step.get("title")
                    or step.get("description")
                    or tool
                    or f"Step {index + 1}"
                ).strip()
                success = step.get("success")
                status = str(
                    step.get("status")
                    or ("failed" if success is False else "completed" if success is True else "recorded")
                ).strip()
                error = str(step.get("error") or "").strip()
                tool_steps.append({
                    "id": str(step.get("id") or step.get("step_id") or f"step-{index + 1}"),
                    "title": title,
                    "status": status,
                    **({"tool": tool} if tool else {}),
                    **({"error": error} if error else {}),
                })
        elif action.get("type") in {"memory_trace", "memory_citation"}:
            for source in payload:
                if not isinstance(source, dict):
                    continue
                source_id = str(source.get("id") or "").strip()
                text = str(source.get("text") or "").strip()
                if not source_id or not text:
                    continue
                score: float | None = None
                if "score" in source:
                    raw_score = source["score"]
                    if isinstance(raw_score, bool) or not isinstance(raw_score, (int, float)):
                        continue
                    try:
                        score = float(raw_score)
                    except OverflowError:
                        continue
                    if not math.isfinite(score):
                        continue
                layer = str(source.get("layer") or "").strip()
                origin = str(source.get("source") or "").strip()
                memory_sources.append({
                    "id": source_id,
                    "text": text,
                    **({"layer": layer} if layer else {}),
                    **({"source": origin} if origin else {}),
                    **({"score": score} if score is not None else {}),
                })

    return tool_steps, memory_sources
