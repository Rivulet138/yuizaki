"""Heartbeat proactive opportunity lifecycle mixin."""

from __future__ import annotations

import asyncio
import logging
import math
import time
import uuid
from datetime import UTC, datetime
from typing import Any

from ..agent.companion_events import CompanionJobCapacityError
from .heartbeat_goals import MAX_HEARTBEAT_GOALS

logger = logging.getLogger(__name__)
OPPORTUNITY_EXPIRY_RETRY_BASE_SECONDS = 0.05
OPPORTUNITY_EXPIRY_RETRY_MAX_SECONDS = 5.0


class HeartbeatOpportunityMixin:
    async def _run_opportunity_expiry(self) -> None:
        while self.state.running:
            with self._opportunity_lock:
                self._expiry_wakeup.clear()
                next_expiry = min(
                    (
                        max(
                            float(item['expires_at']),
                            float(item.get('expiry_retry_at') or 0.0),
                        )
                        for item in self._opportunities.values()
                    ),
                    default=None,
                )
            if next_expiry is None:
                await self._expiry_wakeup.wait()
                continue
            timeout = max(0.0, next_expiry - time.time())
            try:
                await asyncio.wait_for(self._expiry_wakeup.wait(), timeout=timeout)
            except TimeoutError:
                self.expire_opportunities()

    def emit_proactive_opportunity(
        self,
        event: dict[str, Any],
        *,
        workspace_id: str,
    ) -> bool:
        if not self._proactive_policy_authority:
            return False
        if str(event.get('source_kind') or '') != 'completed_turn_followup':
            return False
        return self._emit_opportunity_job(event, workspace_id=workspace_id)

    def proactive_opportunity_ttl_seconds(self) -> float:
        if self._opportunity_ttl_seconds is not None:
            return max(0.01, float(self._opportunity_ttl_seconds))
        return max(60.0, float(self.state.interval_seconds) * 2.0)

    def proactive_interruptible(self) -> bool:
        if self._job_events is None:
            return True
        active = self._job_events.active_job_ids()
        return not any(job_id not in self._opportunities for job_id in active)

    def _emit_opportunity_job(
        self,
        event: dict[str, Any],
        *,
        workspace_id: str | None = None,
    ) -> bool:
        if self._job_events is None:
            return True
        resolved_workspace_id = str(workspace_id or '').strip() or 'default'
        if workspace_id is None and self._workspace_id_provider is not None:
            try:
                resolved_workspace_id = str(self._workspace_id_provider() or 'default').strip() or 'default'
            except Exception:
                logger.exception('Failed to resolve heartbeat workspace id')
        job_id = str(event.get('job_id') or f"heartbeatjob_{uuid.uuid4().hex[:12]}")
        request_id = str(event.get('request_id') or f"heartbeatreq_{uuid.uuid4().hex[:12]}")
        with self._opportunity_lock:
            existing = self._opportunities.get(job_id)
            if existing is not None:
                matches = existing.get('request_id') == request_id and existing.get('workspace_id') == resolved_workspace_id
                if matches:
                    self._publish_proactive_behavior(existing)
                return matches
        goal_id = self.register_goal(
            kind=str(event.get('type') or 'proactive'),
            due_at=time.time(),
            priority=self._goal_priority(event),
            expires_at=None,
            payload={'trigger_reason': event.get('trigger_reason')},
            workspace_id=resolved_workspace_id,
        )
        if not goal_id:
            logger.warning('Heartbeat opportunity skipped because the goal queue is at capacity')
            return False
        turn_id = f"heartbeat:{job_id}"
        run_id = f"heartbeat-accept:{job_id}:{request_id}"
        common = {
            'workspace_id': resolved_workspace_id,
            'session_id': str(event.get('session_id') or 'heartbeat'),
            'turn_id': turn_id,
            'job_id': job_id,
            'request_id': request_id,
            'interruption_epoch': 0,
            'source': 'heartbeat',
            'timestamp': time.time(),
            'run_id': run_id,
        }
        data = {
            'behaviorType': event.get('type'),
            'tick': self.state.tick_count,
            'triggerReason': event.get('trigger_reason'),
            'reasonCode': event.get('reason_code') or event.get('trigger_reason'),
            'sceneConfidence': event.get('scene_confidence', 0.0),
            'userWorkState': event.get('user_work_state', 'unknown'),
            'expectedBenefit': event.get('expected_benefit', 'unspecified'),
            'interruptCost': event.get('interrupt_cost', 'unknown'),
            'goalId': goal_id,
        }
        for source_key, output_key in (
            ('frame_id', 'frameId'),
            ('source_kind', 'sourceKind'),
            ('source_id', 'sourceId'),
        ):
            if event.get(source_key):
                data[output_key] = event[source_key]
        requested_expiry = event.get('expires_at')
        expires_at = (
            float(requested_expiry)
            if requested_expiry is not None
            else time.time() + self.proactive_opportunity_ttl_seconds()
        )
        if not math.isfinite(expires_at) or expires_at <= time.time():
            self._finish_goal(goal_id, 'expired', 'delivery_window_elapsed')
            return False
        try:
            self._job_events.append(status='created', data={**data, 'phase': 'opportunity_requested'}, **common)
        except CompanionJobCapacityError:
            logger.warning('Heartbeat opportunity skipped because the job event log is at active capacity')
            self._finish_goal(goal_id, 'failed', 'job_event_capacity')
            return False
        event['job_id'] = job_id
        event['request_id'] = request_id
        event['goal_id'] = goal_id
        event['expires_at'] = expires_at
        with self._opportunity_lock:
            self._opportunities[job_id] = {
                **common,
                'job_id': job_id,
                'expires_at': expires_at,
                'goal_id': goal_id,
                'frame_id': event.get('frame_id'),
                'source_kind': event.get('source_kind'),
                'source_id': event.get('source_id'),
                'content_code': 'completed_turn_followup',
                'tick': event.get('tick', self.state.tick_count),
                'at': event.get('at') or datetime.fromtimestamp(
                    common['timestamp'],
                    tz=UTC,
                ).isoformat().replace('+00:00', 'Z'),
                'data': data,
                'lifecycle_phase': 'created',
            }
            pending = dict(self._opportunities[job_id])
        self._publish_proactive_behavior(pending)
        self._expiry_wakeup.set()
        return True

    def _publish_proactive_behavior(self, pending: dict[str, Any]) -> None:
        if pending.get('source_kind') != 'completed_turn_followup':
            return
        job_id = str(pending.get('job_id') or '')
        if not job_id or any(item.get('job_id') == job_id for item in self.state.behavior_events):
            return
        behavior = {
            'type': 'completed_turn_followup',
            'workspace_id': pending['workspace_id'],
            'tick': pending.get('tick', 0),
            'at': str(pending.get('at') or ''),
            'job_id': job_id,
            'request_id': str(pending.get('request_id') or ''),
            'source_kind': 'completed_turn_followup',
            'source_id': str(pending.get('source_id') or ''),
            'trigger_reason': 'completed_turn_followup',
            'reason_code': str((pending.get('data') or {}).get('reasonCode') or 'completed_turn_followup'),
            'scene_confidence': float((pending.get('data') or {}).get('sceneConfidence', 0.0) or 0.0),
            'user_work_state': str((pending.get('data') or {}).get('userWorkState') or 'unknown'),
            'expected_benefit': str((pending.get('data') or {}).get('expectedBenefit') or 'unspecified'),
            'interrupt_cost': str((pending.get('data') or {}).get('interruptCost') or 'unknown'),
            'frame_id': str(pending.get('frame_id') or ''),
            'expires_at': float(pending.get('expires_at') or 0.0),
            'content_code': 'completed_turn_followup',
            'content_params': {},
            # Legacy sinks may still require text. This fixed compatibility
            # fallback is never derived from a turn, model reply, or tool data;
            # current renderers localize the closed content_code instead.
            'message': 'Would you like to continue where we left off?',
            'proactive_state': {
                'can_proactively_reach_out': True,
                'trigger_reason': 'completed_turn_followup',
            },
        }
        self.state.behavior_events.append(behavior)
        self.state.behavior_events = self.state.behavior_events[-20:]

    def _remove_proactive_behavior(self, job_id: str) -> None:
        self.state.behavior_events = [
            item for item in self.state.behavior_events if item.get('job_id') != job_id
        ]

    def resolve_opportunity(
        self,
        *,
        job_id: str,
        request_id: str,
        outcome: str,
        reason: str | None = None,
    ) -> bool:
        normalized = str(outcome or '').strip().lower()
        if normalized not in {'delivered', 'suppressed', 'expired', 'cancelled', 'failed'}:
            return False
        with self._opportunity_lock:
            resolved = self._resolved_opportunities.get(job_id)
            if resolved is not None:
                return resolved == (request_id, normalized)
            pending = self._opportunities.get(job_id)
            if pending is None or pending.get('request_id') != request_id:
                return False
            if self._job_events is None or not self._job_events.is_active(job_id):
                return False
            if normalized == 'cancelled':
                status = 'cancelled'
            elif normalized == 'failed':
                status = 'failed'
            else:
                status = 'completed'
            common = {key: pending[key] for key in (
                'workspace_id', 'session_id', 'turn_id', 'job_id', 'request_id',
                'interruption_epoch', 'source',
            )}
            for key in ('conversation_id', 'operation_id', 'run_id', 'step_index'):
                if key in pending:
                    common[key] = pending[key]
            observer = self._proactive_outcome_observer
            if observer is not None and pending.get('source_kind'):
                try:
                    if observer(dict(pending), normalized) is False:
                        return False
                except Exception:
                    logger.exception('Failed to persist proactive opportunity outcome')
                    return False
            try:
                self._job_events.append(
                    status=status,
                    timestamp=time.time(),
                    data={
                        **pending['data'],
                        'phase': 'opportunity_resolved',
                        'outcome': normalized,
                        **({'reason': reason} if reason else {}),
                    },
                    **common,
                )
            except (CompanionJobCapacityError, KeyError, ValueError):
                logger.exception('Failed to append heartbeat opportunity terminal event')
                return False
            self._opportunities.pop(job_id, None)
            self._remove_proactive_behavior(job_id)
            self._resolved_opportunities[job_id] = (request_id, normalized)
            if len(self._resolved_opportunities) > MAX_HEARTBEAT_GOALS * 4:
                self._resolved_opportunities.pop(next(iter(self._resolved_opportunities)))
            self._finish_goal(str(pending.get('goal_id') or ''), normalized, reason)
        return True

    def cancel_proactive_opportunities(
        self,
        *,
        workspace_id: str,
        source_kind: str,
        reason: str,
        frame_id: str | None = None,
    ) -> int:
        with self._opportunity_lock:
            pending = [
                (job_id, str(item.get('request_id') or ''))
                for job_id, item in self._opportunities.items()
                if item.get('workspace_id') == workspace_id
                and item.get('source_kind') == source_kind
                and (frame_id is None or item.get('frame_id') == frame_id)
            ]
        resolved = 0
        for job_id, request_id in pending:
            if self.resolve_opportunity(
                job_id=job_id,
                request_id=request_id,
                outcome='cancelled',
                reason=reason,
            ):
                resolved += 1
        return resolved

    def expire_opportunities(self, now: float | None = None) -> int:
        current = time.time() if now is None else float(now)
        retry_clock = time.time()
        with self._opportunity_lock:
            expired = [
                (job_id, str(item['request_id']))
                for job_id, item in self._opportunities.items()
                if current >= float(item['expires_at'])
                and retry_clock >= float(item.get('expiry_retry_at') or 0.0)
            ]
        resolved = 0
        for job_id, request_id in expired:
            if self.resolve_opportunity(
                job_id=job_id,
                request_id=request_id,
                outcome='expired',
                reason='delivery_window_elapsed',
            ):
                resolved += 1
                continue
            with self._opportunity_lock:
                pending = self._opportunities.get(job_id)
                if pending is None or pending.get('request_id') != request_id:
                    continue
                attempts = int(pending.get('expiry_retry_attempts') or 0) + 1
                backoff = min(
                    OPPORTUNITY_EXPIRY_RETRY_MAX_SECONDS,
                    OPPORTUNITY_EXPIRY_RETRY_BASE_SECONDS * (2 ** min(attempts, 7)),
                )
                pending['expiry_retry_attempts'] = attempts
                pending['expiry_retry_at'] = retry_clock + backoff
        return resolved

    def cancel_opportunities(self, *, reason: str) -> int:
        with self._opportunity_lock:
            pending = [(job_id, str(item['request_id'])) for job_id, item in self._opportunities.items()]
        resolved = 0
        for job_id, request_id in pending:
            if self.resolve_opportunity(job_id=job_id, request_id=request_id, outcome='cancelled', reason=reason):
                resolved += 1
        return resolved
