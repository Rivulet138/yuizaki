"""Heartbeat goal lifecycle mixin."""

from __future__ import annotations

import logging
import math
import time
import uuid
from typing import Any

logger = logging.getLogger(__name__)
MAX_HEARTBEAT_GOALS = 32


class HeartbeatGoalMixin:
    @staticmethod
    def _goal_priority(event: dict[str, Any]) -> int:
        kind = str(event.get('type') or '').lower()
        if kind in {'reminder', 'care_signal'}:
            return 2
        if kind in {'suggestion', 'idle_prompt'}:
            return 1
        return 0

    def register_goal(
        self,
        *,
        kind: str,
        due_at: float | None = None,
        priority: int = 0,
        cooldown_seconds: float = 0.0,
        expires_at: float | None = None,
        payload: dict[str, Any] | None = None,
        workspace_id: str | None = None,
    ) -> str:
        now = time.time()
        goal_id = f"heartbeatgoal_{uuid.uuid4().hex[:12]}"
        raw_due = now if due_at is None else float(due_at)
        raw_expiry = None if expires_at is None else float(expires_at)
        raw_cooldown = float(cooldown_seconds)
        if not math.isfinite(raw_due) or (raw_expiry is not None and not math.isfinite(raw_expiry)) or not math.isfinite(raw_cooldown):
            return ''
        due = max(0.0, raw_due)
        expiry = None if raw_expiry is None else max(due, raw_expiry)
        cooldown = max(0.0, raw_cooldown)
        goal = {
            'goal_id': goal_id,
            'kind': str(kind or 'proactive'),
            'due_at': due,
            'priority': max(-10, min(10, int(priority))),
            'cooldown_seconds': cooldown,
            'expires_at': expiry,
            'state': 'pending',
            'created_at': now,
            'updated_at': now,
            'payload': dict(payload or {}),
            **({'workspace_id': workspace_id} if workspace_id else {}),
        }
        snapshot: list[dict[str, Any]] = []
        with self._goal_lock:
            if len(self._goals) >= MAX_HEARTBEAT_GOALS:
                terminal_id = next((key for key, value in self._goals.items() if value['state'] in {'completed', 'cancelled', 'expired', 'failed'}), None)
                if terminal_id is None:
                    return ''
                self._goals.pop(terminal_id, None)
            self._goals[goal_id] = goal
            snapshot = self._goal_snapshot_unlocked()
            self.state.goals = snapshot
        self._persist_goal_snapshot(snapshot)
        return goal_id

    def _finish_goal(self, goal_id: str, outcome: str, reason: str | None = None) -> None:
        if not goal_id:
            return
        snapshot: list[dict[str, Any]] = []
        with self._goal_lock:
            goal = self._goals.get(goal_id)
            if goal is None:
                return
            if str(goal.get('state') or '') in {'completed', 'cancelled', 'expired', 'failed', 'interrupted'}:
                return
            state = 'completed' if outcome in {'delivered', 'suppressed'} else outcome
            goal['state'] = state
            goal['updated_at'] = time.time()
            if reason:
                goal['reason'] = reason
            snapshot = self._goal_snapshot_unlocked()
            self.state.goals = snapshot
        self._persist_goal_snapshot(snapshot)

    def cancel_goal(self, goal_id: str, reason: str = 'cancelled') -> bool:
        """Cancel a goal exactly once and resolve any linked opportunity job.

        The operation is idempotent: cancelling an already-cancelled goal succeeds,
        while terminal goals with another outcome are left unchanged.
        """
        normalized_id = str(goal_id or '').strip()
        if not normalized_id:
            return False
        with self._goal_lock:
            goal = self._goals.get(normalized_id)
            if goal is None:
                return False
            current_state = str(goal.get('state') or 'pending')
            if current_state == 'cancelled':
                return True
            if current_state in {'completed', 'failed', 'expired', 'interrupted'}:
                return False
        with self._opportunity_lock:
            linked = next(
                (
                    (job_id, str(item.get('request_id') or ''))
                    for job_id, item in self._opportunities.items()
                    if str(item.get('goal_id') or '') == normalized_id
                ),
                None,
            )
        if linked is not None and linked[1]:
            resolved = self.resolve_opportunity(
                job_id=linked[0],
                request_id=linked[1],
                outcome='cancelled',
                reason=reason,
            )
            if resolved:
                return True
            with self._goal_lock:
                return str(self._goals.get(normalized_id, {}).get('state') or '') == 'cancelled'
        self._finish_goal(normalized_id, 'cancelled', reason)
        return True

    def _load_goals(self) -> None:
        if self._goal_store is None:
            return
        try:
            loaded = self._goal_store.load()
        except Exception:
            logger.exception('Failed to load heartbeat goals')
            return
        changed = False
        now = time.time()
        with self._goal_lock:
            for goal in loaded[-MAX_HEARTBEAT_GOALS:]:
                goal_id = str(goal.get('goal_id') or '').strip()
                if goal_id:
                    restored = dict(goal)
                    if str(restored.get('state') or 'pending') not in {
                        'completed', 'cancelled', 'expired', 'failed', 'interrupted',
                    }:
                        restored['state'] = 'interrupted'
                        restored['reason'] = 'runtime_restart'
                        restored['updated_at'] = now
                        changed = True
                    self._goals[goal_id] = restored
            snapshot = self._goal_snapshot_unlocked()
        if changed:
            self._persist_goal_snapshot(snapshot)

    def _persist_goal_snapshot(self, goals: list[dict[str, Any]]) -> None:
        if self._goal_store is None:
            return
        try:
            self._goal_store.save(goals)
        except Exception:
            logger.exception('Failed to persist heartbeat goals')

    def _persist_goals(self) -> None:
        self._persist_goal_snapshot(self.goal_snapshot())

    def _goal_snapshot_unlocked(self) -> list[dict[str, Any]]:
        goals = []
        for goal in self._goals.values():
            try:
                priority = max(-10, min(10, int(goal.get('priority', 0))))
                due_at = max(0.0, float(goal.get('due_at', 0.0)))
            except (TypeError, ValueError, OverflowError):
                continue
            goals.append({**goal, 'priority': priority, 'due_at': due_at, 'payload': dict(goal.get('payload') or {})})
        goals.sort(key=lambda goal: (-int(goal.get('priority', 0)), float(goal.get('due_at', 0.0)), str(goal.get('goal_id'))))
        return goals[:MAX_HEARTBEAT_GOALS]

    def goal_snapshot(self) -> list[dict[str, Any]]:
        with self._goal_lock:
            return self._goal_snapshot_unlocked()

