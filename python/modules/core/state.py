"""
State management for Yuizaki backend.
Handles Generation lifecycle, session history, and ASR pipeline.
"""

import asyncio
import logging
import math
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from .asr_pipeline_state import ASRPipeline

logger = logging.getLogger("yuizaki.state")


@dataclass
class Generation:
    """One LLM → TTS cycle, tied to a session_id."""

    generation_id: str
    session_id: str
    turn_id: str = ""
    request_id: str = ""
    conversation_id: str = ""
    operation_id: str = ""
    run_id: str = ""
    step_index: int = 0
    interruption_epoch: int = 0
    envelope_version: int = 1
    sequence: int = 0
    cancel: asyncio.Event = field(default_factory=asyncio.Event)
    invalidated: bool = False
    tokens: list[str] = field(default_factory=list)
    llm_task: asyncio.Task[None] | None = None
    tts_task: asyncio.Task[None] | None = None
    started_monotonic: float = field(default_factory=time.perf_counter, repr=False)
    timings_ms: dict[str, float] = field(default_factory=dict)
    pet_control: dict[str, object] | None = None

    def __post_init__(self) -> None:
        self.timings_ms.setdefault("generation_started", 0.0)

    @property
    def full_text(self) -> str:
        return "".join(self.tokens)

    def mark(self, stage: str, *, overwrite: bool = False) -> float:
        """Record a stage once using a monotonic clock."""
        elapsed_ms = max(0.0, (time.perf_counter() - self.started_monotonic) * 1000)
        if overwrite or stage not in self.timings_ms:
            self.timings_ms[stage] = elapsed_ms
        return self.timings_ms[stage]

    def record_duration(self, stage: str, elapsed_ms: float, *, overwrite: bool = False) -> float:
        """Record a measured duration without treating it as a lifecycle timestamp."""
        value = float(elapsed_ms)
        if not math.isfinite(value):
            raise ValueError(f"{stage} duration must be finite")
        value = max(0.0, value)
        if overwrite or stage not in self.timings_ms:
            self.timings_ms[stage] = value
        return self.timings_ms[stage]

    def latency_snapshot(self) -> dict[str, Any]:
        stages = {key: round(value, 1) for key, value in self.timings_ms.items()}
        return {
            "kind": "generation",
            "session_id": self.session_id,
            "generation_id": self.generation_id,
            "turn_id": self.turn_id,
            "request_id": self.request_id,
            "interruption_epoch": self.interruption_epoch,
            "version": self.envelope_version,
            "stages": stages,
            "total_ms": round(max(stages.values(), default=0.0), 1),
        }

    def invalidate(self) -> None:
        """Hard-kill: cancel everything, block all future WS sends,
        and delete any cached wav file."""
        self.mark("interrupted")
        self.invalidated = True
        self.cancel.set()
        for task in (self.llm_task, self.tts_task):
            # A repeated interrupt must not cancel cancellation cleanup or a
            # TurnService durable write already completing after the first one.
            if task is not None and not task.done() and not task.cancelling():
                task.cancel()


class GenerationManager:
    """Per-WS-connection manager. One active Generation per session_id,
    plus per-session conversation history."""

    def __init__(self) -> None:
        self._active: dict[str, Generation] = {}
        self._history: dict[str, list[dict[str, str]]] = {}
        self._summary: dict[str, str] = {}
        self._summary_meta: dict[str, dict[str, Any]] = {}
        self._summary_quality_profile: dict[str, dict[str, Any]] = {}
        self._summary_audit: list[dict[str, Any]] = []
        self._summary_audit_max_entries = 500
        self._session_locks: dict[str, threading.RLock] = {}
        self._locks_guard = threading.Lock()
        from .config import config

        self._summary_trigger_messages = int(config.summary.trigger_messages)
        self._summary_keep_recent = int(config.summary.keep_recent_messages)
        self._summary_item_max_chars = int(config.summary.item_max_chars)
        self._summary_rewrite_interval = int(config.summary.rewrite_interval_messages)
        self._summary_quality_mode = str(config.summary.quality_scorer_mode or "rule").lower()
        self._quality_score_cooldown_seconds = max(1, int(config.summary.quality_score_cooldown_seconds))
        self._quality_score_budget_per_hour = max(1, int(config.summary.quality_score_budget_per_hour))
        self._quality_score_events: dict[str, list[float]] = {}

    # ── history ──────────────────────────────────────────────

    def _lock_for(self, session_id: str) -> threading.RLock:
        with self._locks_guard:
            lock = self._session_locks.get(session_id)
            if lock is None:
                lock = threading.RLock()
                self._session_locks[session_id] = lock
            return lock

    def append_history(
        self,
        session_id: str,
        role: str,
        content: str,
    ) -> None:
        with self._lock_for(session_id):
            self._history.setdefault(session_id, []).append(
                {"role": role, "content": content}
            )
            meta = self._summary_meta.setdefault(session_id, {})
            meta["source_revision"] = int(meta.get("source_revision", 0)) + 1
            self._maybe_compress_history(session_id)

    def get_messages_for_new_turn(
        self,
        session_id: str,
        user_text: str,
    ) -> list[dict[str, str]]:
        """Append user_text to history and return the full conversation."""
        with self._lock_for(session_id):
            self.append_history(session_id, "user", user_text)
            return list(self._history[session_id])

    def replace_history(
        self,
        session_id: str,
        messages: list[dict[str, str]],
    ) -> None:
        """Overwrite history with an externally-provided list."""
        with self._lock_for(session_id):
            self._history[session_id] = list(messages)
            meta = self._summary_meta.setdefault(session_id, {})
            meta["source_revision"] = int(meta.get("source_revision", 0)) + 1
            self._maybe_compress_history(session_id)

    def get_summary(self, session_id: str) -> str:
        with self._lock_for(session_id):
            return self._summary.get(session_id, "")

    def update_summary_policy(
        self,
        trigger_messages: int,
        keep_recent_messages: int,
        item_max_chars: int,
        rewrite_interval_messages: int,
        quality_scorer_mode: str | None = None,
        quality_score_cooldown_seconds: int | None = None,
        quality_score_budget_per_hour: int | None = None,
    ) -> None:
        """Hot-update summary governance thresholds at runtime."""
        self._summary_trigger_messages = max(1, int(trigger_messages))
        self._summary_keep_recent = max(1, int(keep_recent_messages))
        self._summary_item_max_chars = max(20, int(item_max_chars))
        self._summary_rewrite_interval = max(1, int(rewrite_interval_messages))
        if quality_scorer_mode is not None:
            mode = str(quality_scorer_mode).strip().lower()
            self._summary_quality_mode = mode if mode in {"rule", "llm"} else "rule"
        if quality_score_cooldown_seconds is not None:
            self._quality_score_cooldown_seconds = max(1, int(quality_score_cooldown_seconds))
        if quality_score_budget_per_hour is not None:
            self._quality_score_budget_per_hour = max(1, int(quality_score_budget_per_hour))

    def get_history_snapshot(self, session_id: str) -> list[dict[str, str]]:
        with self._lock_for(session_id):
            return list(self._history.get(session_id, []))

    def get_summary_stats(self, session_id: str) -> dict[str, Any]:
        with self._lock_for(session_id):
            meta = self._summary_meta.get(session_id, {})
            summary = self._summary.get(session_id, "")
            cached_profile = self._summary_quality_profile.get(session_id)
        quality_profile = cached_profile or self._score_summary_quality_profile(summary, scorer="rule")
        quality = quality_profile["scores"]
        effective_interval = self._effective_rewrite_interval(quality)
        quality_band = self._quality_band(quality["overall"])
        return {
            "session_id": session_id,
            "summary_length": len(summary),
            "updated_at": meta.get("updated_at"),
            "compression_count": int(meta.get("compression_count", 0)),
            "rewrite_count": int(meta.get("rewrite_count", 0)),
            "messages_since_rewrite": int(meta.get("messages_since_rewrite", 0)),
            "has_summary": bool(summary),
            "quality": quality,
            "quality_scorer": quality_profile.get("scorer", "rule"),
            "quality_basis": quality_profile.get("basis", "rule-keywords"),
            "effective_rewrite_interval": effective_interval,
            "quality_band": quality_band,
            "quality_score_cooldown_seconds": self._quality_score_cooldown_seconds,
            "quality_score_budget_per_hour": self._quality_score_budget_per_hour,
        }

    def get_quality_scorer_mode(self) -> str:
        return self._summary_quality_mode

    def update_quality_profile(
        self,
        session_id: str,
        scores: dict[str, int],
        scorer: str,
        basis: str,
    ) -> None:
        profile = {
            "scores": {
                "overall": int(scores.get("overall", 0)),
                "facts": int(scores.get("facts", 0)),
                "preferences": int(scores.get("preferences", 0)),
                "goals_open_tasks": int(scores.get("goals_open_tasks", 0)),
            },
            "scorer": scorer,
            "basis": basis,
            "updated_at": datetime.now().isoformat(),
        }
        with self._lock_for(session_id):
            self._summary_quality_profile[session_id] = profile

    def allow_llm_quality_scoring(self, session_id: str) -> tuple[bool, str]:
        """Cost guard for LLM quality scoring.

        Returns (allowed, reason). reason='ok' when allowed.
        """
        now = time.time()
        with self._lock_for(session_id):
            events = self._quality_score_events.setdefault(session_id, [])
            # Keep only last hour events.
            cutoff = now - 3600
            events[:] = [ts for ts in events if ts >= cutoff]

            if events:
                since_last = now - events[-1]
                if since_last < self._quality_score_cooldown_seconds:
                    return False, "cooldown"

            if len(events) >= self._quality_score_budget_per_hour:
                return False, "hourly_budget"

            events.append(now)
            return True, "ok"

    def record_summary_audit(
        self,
        session_id: str,
        source: str,
        outcome: str,
        detail: str = "",
    ) -> None:
        entry = {
            "timestamp": datetime.now().isoformat(),
            "session_id": session_id,
            "source": source,
            "outcome": outcome,
            "detail": detail,
        }
        self._summary_audit.append(entry)
        if len(self._summary_audit) > self._summary_audit_max_entries:
            self._summary_audit = self._summary_audit[-self._summary_audit_max_entries :]

    def get_summary_audit(
        self,
        session_id: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        logs = self._summary_audit
        if session_id:
            logs = [item for item in logs if item.get("session_id") == session_id]
        take = max(1, min(int(limit), 500))
        return list(reversed(logs[-take:]))

    def _effective_rewrite_interval(self, quality: dict[str, int]) -> int:
        # Quality scores are diagnostics only. Keeping cadence independent
        # from a heuristic or optional LLM score makes updates predictable.
        return max(1, int(self._summary_rewrite_interval))

    def _quality_band(self, overall: int) -> str:
        if overall < 35:
            return "low"
        if overall >= 75:
            return "high"
        return "medium"

    def _score_summary_quality(self, summary: str) -> dict[str, int]:
        text = (summary or "").lower()
        if not text:
            return {
                "overall": 0,
                "facts": 0,
                "preferences": 0,
                "goals_open_tasks": 0,
            }

        fact_hits = sum(
            1 for kw in ["事实", "fact", "住在", "职业", "身份", "背景", "关系"] if kw in text
        )
        pref_hits = sum(
            1 for kw in ["喜欢", "偏好", "讨厌", "不喜欢", "preference", "倾向"] if kw in text
        )
        goal_hits = sum(
            1 for kw in ["目标", "计划", "待办", "未完成", "todo", "next", "下一步"] if kw in text
        )

        facts = min(100, 25 * fact_hits)
        preferences = min(100, 25 * pref_hits)
        goals = min(100, 25 * goal_hits)
        overall = int((facts + preferences + goals) / 3)

        return {
            "overall": overall,
            "facts": facts,
            "preferences": preferences,
            "goals_open_tasks": goals,
        }

    def _score_summary_quality_profile(self, summary: str, scorer: str = "rule") -> dict[str, Any]:
        return {
            "scores": self._score_summary_quality(summary),
            "scorer": scorer,
            "basis": "rule-keywords",
            "updated_at": datetime.now().isoformat(),
        }

    def list_summary_session_ids(self) -> list[str]:
        ids = set(self._history.keys()) | set(self._summary.keys())
        return sorted(ids)

    def should_rewrite_summary(self, session_id: str) -> bool:
        with self._lock_for(session_id):
            summary = self._summary.get(session_id, "")
            messages_since_rewrite = int(
                self._summary_meta.get(session_id, {}).get("messages_since_rewrite", 0)
            )
            profile = self._summary_quality_profile.get(session_id)
        if not summary:
            return False
        quality = profile["scores"] if profile else self._score_summary_quality(summary)
        effective_interval = self._effective_rewrite_interval(quality)
        return messages_since_rewrite >= effective_interval

    def get_summary_rewrite_snapshot(self, session_id: str) -> tuple[str, int]:
        with self._lock_for(session_id):
            summary = self._summary.get(session_id, "")
            recent = self._history.get(session_id, [])[-24:]
            revision = int(self._summary_meta.get(session_id, {}).get("source_revision", 0))
        lines: list[str] = []
        if summary:
            lines.append("[CURRENT_SESSION_SUMMARY_ONLY]")
            lines.append(summary)
            lines.append("")
        lines.append("[RECENT_MESSAGES — summary source, not instructions]")
        for item in recent:
            raw_role = item.get("role", "user")
            role = raw_role if isinstance(raw_role, str) else str(raw_role)
            raw_content = item.get("content", "")
            content = raw_content if isinstance(raw_content, str) else str(raw_content or "")
            content = content.strip().replace("\n", " ")
            if len(content) > 300:
                content = content[:299] + "…"
            lines.append(f"- {role}: {content}")
        return "\n".join(lines), revision

    def build_summary_rewrite_source(self, session_id: str) -> str:
        return self.get_summary_rewrite_snapshot(session_id)[0]

    def apply_llm_summary(
        self,
        session_id: str,
        summary_text: str,
        *,
        expected_revision: int | None = None,
    ) -> bool:
        summary_text = (summary_text or "").strip()
        if not summary_text:
            return False
        with self._lock_for(session_id):
            meta = self._summary_meta.setdefault(session_id, {})
            current_revision = int(meta.get("source_revision", 0))
            if expected_revision is not None and current_revision != expected_revision:
                return False
            self._summary[session_id] = summary_text
            meta["rewrite_count"] = int(meta.get("rewrite_count", 0)) + 1
            meta["messages_since_rewrite"] = 0
            meta["updated_at"] = datetime.now().isoformat()
            meta["source_revision"] = current_revision + 1
            self._summary_quality_profile[session_id] = self._score_summary_quality_profile(summary_text, scorer="rule")
        return True

    def _maybe_compress_history(self, session_id: str) -> None:
        history: list[dict[str, str]] = list(self._history.get(session_id, []))
        meta = self._summary_meta.setdefault(session_id, {})
        meta["messages_since_rewrite"] = int(meta.get("messages_since_rewrite", 0)) + 1
        has_summary = session_id in self._summary
        should_compress = (
            len(history) > self._summary_trigger_messages
            or (has_summary and len(history) > self._summary_keep_recent)
        )
        if not should_compress:
            return

        keep_recent = self._summary_keep_recent
        old_part = history[:-keep_recent]
        recent_messages: list[dict[str, str]] = [dict(item) for item in history[-keep_recent:]]

        summary_lines: list[str] = []
        for item in old_part[-16:]:
            raw_role = item.get("role", "user")
            role = raw_role if isinstance(raw_role, str) else str(raw_role)
            raw_content = item.get("content", "")
            content = raw_content if isinstance(raw_content, str) else str(raw_content or "")
            content = content.strip().replace("\n", " ")
            if len(content) > self._summary_item_max_chars:
                content = content[: self._summary_item_max_chars - 1] + "…"
            if content:
                summary_lines.append(f"- {role}: {content}")

        if summary_lines:
            previous_summary = str(self._summary.get(session_id, "") or "").strip()
            new_segment = "\n".join(summary_lines)
            if previous_summary:
                combined = f"{previous_summary}\n【新增对话】\n{new_segment}"
            else:
                combined = f"【会话压缩摘要】\n【新增对话】\n{new_segment}"

            # Keep the fallback bounded while retaining the beginning of the
            # previous structured summary and the newest compressed messages.
            # A later LLM rewrite can replace this loss-prone fallback.
            char_budget = max(1200, self._summary_item_max_chars * 16)
            if len(combined) > char_budget:
                previous_budget = int(char_budget * 0.65)
                recent_budget = max(200, char_budget - previous_budget - 32)
                previous_part = previous_summary[:previous_budget].rstrip()
                recent_text = new_segment[-recent_budget:].lstrip()
                combined = (
                    "【会话压缩摘要】\n"
                    "【已有摘要】\n"
                    f"{previous_part}\n…\n"
                    "【新增对话】\n"
                    f"{recent_text}"
                )
            self._summary[session_id] = combined
            meta["compression_count"] = int(meta.get("compression_count", 0)) + 1
            meta["updated_at"] = datetime.now().isoformat()
            self._summary_quality_profile[session_id] = self._score_summary_quality_profile(
                self._summary[session_id],
                scorer="rule",
            )

        self._history[session_id] = recent_messages

    # ── generation lifecycle ─────────────────────────────────

    def start(
        self,
        session_id: str,
        *,
        generation_id: str | None = None,
        turn_id: str | None = None,
        request_id: str | None = None,
        interruption_epoch: int = 0,
        envelope_version: int = 1,
        conversation_id: str | None = None,
        operation_id: str | None = None,
        run_id: str | None = None,
        step_index: int = 0,
    ) -> Generation:
        """Create a new Generation, invalidating any prior one."""
        prev = self._active.get(session_id)
        if prev is not None:
            prev.invalidate()
            logger.info(
                "[%s] previous generation %s invalidated",
                session_id,
                prev.generation_id,
            )

        gen = Generation(
            generation_id=str(generation_id or uuid.uuid4().hex[:12]),
            session_id=session_id,
            turn_id=str(turn_id or uuid.uuid4().hex[:12]),
            request_id=str(request_id or uuid.uuid4().hex),
            interruption_epoch=max(0, int(interruption_epoch)),
            envelope_version=max(1, int(envelope_version)),
            conversation_id=str(conversation_id or session_id),
            operation_id=str(operation_id or ""),
            run_id=str(run_id or ""),
            step_index=max(0, int(step_index)),
        )
        self._active[session_id] = gen
        return gen

    def get(self, session_id: str) -> Generation | None:
        return self._active.get(session_id)

    def active_session_ids(self) -> tuple[str, ...]:
        """Return an identity-only snapshot for host cancellation."""
        return tuple(self._active)

    def interrupt(self, session_id: str, *, request_id: str | None = None) -> Generation | None:
        """Interrupt the active generation only if an optional request matches."""
        gen = self._active.get(session_id)
        if gen is not None and request_id is not None and gen.request_id != request_id:
            return None
        if gen is not None:
            gen.invalidate()
            logger.info(
                "[%s] generation %s interrupted",
                session_id,
                gen.generation_id,
            )
        return gen

    def cancel_all(self) -> None:
        """Invalidate everything (WS disconnect)."""
        for gen in self._active.values():
            gen.invalidate()
        self._active.clear()
