from __future__ import annotations

import asyncio
import logging
import math
import time
import uuid
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from threading import Lock
from typing import Any

from ..agent.companion_events import CompanionJobCapacityError, CompanionJobEventLog
from .companion_policy import (
    apply_behavior_modifiers,
    build_base_behavior_event,
    build_behavior_profile,
    evaluate_proactive_policy,
)
from .heartbeat_goal_store import HeartbeatGoalStore
from .heartbeat_goals import MAX_HEARTBEAT_GOALS, HeartbeatGoalMixin

logger = logging.getLogger(__name__)
DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 60
OPPORTUNITY_EXPIRY_RETRY_BASE_SECONDS = 0.05
OPPORTUNITY_EXPIRY_RETRY_MAX_SECONDS = 5.0


@dataclass
class HeartbeatState:
    running: bool = False
    interval_seconds: int = DEFAULT_HEARTBEAT_INTERVAL_SECONDS
    tick_count: int = 0
    last_tick_at: str | None = None
    events: list[dict[str, Any]] = field(default_factory=list)
    behavior_events: list[dict[str, Any]] = field(default_factory=list)
    persona: dict[str, Any] = field(default_factory=lambda: {
        'mood': 'neutral',
        'energy': 1.0,
        'affinity': 0.5,
    })
    last_relationship_snapshot: dict[str, Any] | None = None
    goals: list[dict[str, Any]] = field(default_factory=list)


class HeartbeatScheduler(HeartbeatGoalMixin):
    def __init__(self, interval_seconds: int = DEFAULT_HEARTBEAT_INTERVAL_SECONDS, trace_provider=None, companion_provider=None, companion_persist=None, relationship_memory_writer=None, relationship_history_provider=None, relationship_summary_provider=None, workspace_id_provider=None, job_event_log: CompanionJobEventLog | None = None, opportunity_ttl_seconds: float | None = None, goal_store: HeartbeatGoalStore | None = None):
        self.state = HeartbeatState(interval_seconds=interval_seconds)
        self._task: asyncio.Task[Any] | None = None
        self._expiry_task: asyncio.Task[Any] | None = None
        self._expiry_wakeup = asyncio.Event()
        self._trace_provider = trace_provider
        self._companion_provider = companion_provider
        self._companion_persist = companion_persist
        self._relationship_memory_writer = relationship_memory_writer
        self._relationship_history_provider = relationship_history_provider
        self._relationship_summary_provider = relationship_summary_provider
        self._workspace_id_provider = workspace_id_provider
        self._job_events = job_event_log
        self._opportunities: dict[str, dict[str, Any]] = {}
        self._resolved_opportunities: dict[str, tuple[str, str]] = {}
        self._opportunity_lock = Lock()
        self._goals: dict[str, dict[str, Any]] = {}
        self._goal_lock = Lock()
        self._goal_store = goal_store
        self._opportunity_ttl_seconds = opportunity_ttl_seconds
        self._proactive_policy_authority = False
        self._proactive_outcome_observer = None
        self._load_goals()
        self.state.goals = self.goal_snapshot()

    def set_proactive_outcome_observer(self, observer) -> None:
        """Bind the backend policy authority for proactive opportunity outcomes."""
        self._proactive_policy_authority = observer is not None
        self._proactive_outcome_observer = observer

    async def start(self):
        if self._task and not self._task.done():
            return
        self.state.running = True
        self._task = asyncio.create_task(self._run())
        self._expiry_task = asyncio.create_task(self._run_opportunity_expiry())

    async def stop(self):
        self.state.running = False
        if self._task and not self._task.done():
            self._task.cancel()
            with suppress(asyncio.CancelledError):
                await self._task
        self._task = None
        if self._expiry_task and not self._expiry_task.done():
            self._expiry_task.cancel()
            with suppress(asyncio.CancelledError):
                await self._expiry_task
        self._expiry_task = None
        self.cancel_opportunities(reason='heartbeat_stopped')
        self._persist_goals()

    async def _run(self):
        while self.state.running:
            await asyncio.sleep(self.state.interval_seconds)
            self.state.tick_count += 1
            self.state.last_tick_at = datetime.now(UTC).isoformat().replace('+00:00', 'Z')
            self._sync_companion_defaults()
            self._update_persona_state()
            self._emit_behavior_events()
            self._persist_companion_state()
            await self._persist_relationship_memory_nonblocking()
            self.state.events.append({
                'tick': self.state.tick_count,
                'at': self.state.last_tick_at,
                'persona': dict(self.state.persona),
            })
            self.state.events = self.state.events[-50:]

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

    def _sync_companion_defaults(self):
        companion = self._companion_provider() if self._companion_provider else None
        if not isinstance(companion, dict):
            return
        emotion_state = companion.get('emotion_state')
        affinity_state = companion.get('affinity_state')
        energy_state = companion.get('energy_state')
        if emotion_state:
            self.state.persona['mood'] = str(emotion_state)
        if affinity_state is not None:
            self.state.persona['affinity'] = float(affinity_state)
        if energy_state is not None:
            self.state.persona['energy'] = float(energy_state)

    def _update_persona_state(self):
        energy = max(0.2, round(float(self.state.persona['energy']) - 0.01, 3))
        affinity = min(1.0, round(float(self.state.persona['affinity']) + 0.002, 3))

        if energy < 0.35:
            mood = 'tired'
        elif energy < 0.5 and affinity > 0.7:
            mood = 'gentle'
        elif affinity > 0.75:
            mood = 'warm'
        elif self.state.tick_count % 5 == 0:
            mood = 'curious'
        else:
            mood = 'neutral'

        self.state.persona.update({
            'energy': energy,
            'affinity': affinity,
            'mood': mood,
        })

    def _emit_behavior_events(self):
        mood = self.state.persona['mood']
        companion = self._companion_provider() if self._companion_provider else None
        companion_name = companion.get('name') if isinstance(companion, dict) else None
        temperament = companion.get('temperament') if isinstance(companion, dict) else None
        attachment_style = companion.get('attachment_style') if isinstance(companion, dict) else None
        support_style = companion.get('support_style') if isinstance(companion, dict) else None
        event: dict[str, Any] | None = None
        recent_same_type = self.state.behavior_events[-1]['type'] if self.state.behavior_events else None
        latest_trace = self._trace_provider() if self._trace_provider else None
        trace_layers = latest_trace.get('layers', []) if isinstance(latest_trace, dict) else []
        recall_count = int(latest_trace.get('recall_count', 0)) if isinstance(latest_trace, dict) else 0
        relationship_history = self._relationship_history_provider() if self._relationship_history_provider else []
        recent_kinds = [
            str(kind)
            for item in relationship_history
            if isinstance(item, dict)
            for kind in [item.get('kind')]
            if kind
        ]
        relationship_summary = self._relationship_summary_provider() if self._relationship_summary_provider else {}

        proactive_state = evaluate_proactive_policy(
            mood=str(mood),
            tick_count=int(self.state.tick_count),
            relationship_summary=relationship_summary,
            recent_kinds=recent_kinds,
            attachment_style=attachment_style,
            support_style=support_style,
            energy=float(self.state.persona['energy']),
        )
        behavior_profile = build_behavior_profile(
            support_style=support_style if isinstance(support_style, str) else None,
            attachment_style=attachment_style if isinstance(attachment_style, str) else None,
            temperament=temperament if isinstance(temperament, str) else None,
            readiness_band=str(proactive_state.get('readiness_band') or 'medium'),
        )

        warm_interval = 4
        gentle_interval = 3
        if attachment_style == 'attached':
            warm_interval = 3
            gentle_interval = 2
        elif attachment_style == 'independent':
            warm_interval = 6
            gentle_interval = 4

        if relationship_summary.get('recent_gratitude_count', 0) >= 2:
            warm_interval = max(2, warm_interval - 1)
        if relationship_summary.get('milestone_count', 0) >= 3:
            gentle_interval = max(2, gentle_interval - 1)
        if relationship_summary.get('milestone_salience') == 'high':
            warm_interval = max(2, warm_interval - 1)
            gentle_interval = max(2, gentle_interval - 1)
        if relationship_summary.get('relationship_stage') == 'close':
            warm_interval = max(2, warm_interval - 1)
            gentle_interval = max(2, gentle_interval - 1)
        elif relationship_summary.get('relationship_stage') == 'stable':
            warm_interval = max(3, warm_interval - 1)
        if relationship_summary.get('proactive_budget', 1.0) >= 1.2:
            warm_interval = max(2, warm_interval - 1)

        warm_interval = int(proactive_state.get('warm_interval') or warm_interval)
        gentle_interval = int(proactive_state.get('gentle_interval') or gentle_interval)

        if not proactive_state.get('can_proactively_reach_out', True):
            self.state.last_relationship_snapshot = {
                **(self.state.last_relationship_snapshot or {}),
                'proactive_state': proactive_state,
                'behavior_profile': behavior_profile,
            }
            return

        event = build_base_behavior_event(
            mood=str(mood),
            tick_count=int(self.state.tick_count),
            warm_interval=warm_interval,
            gentle_interval=gentle_interval,
        )

        event = apply_behavior_modifiers(
            event,
            trace_layers=[str(item) for item in trace_layers if item],
            recall_count=recall_count,
            recent_kinds=[str(item) for item in recent_kinds if item],
            relationship_summary=relationship_summary if isinstance(relationship_summary, dict) else {},
            temperament=temperament if isinstance(temperament, str) else None,
            attachment_style=attachment_style if isinstance(attachment_style, str) else None,
            support_style=support_style if isinstance(support_style, str) else None,
        )

        if event:
            event['trigger_reason'] = proactive_state.get('trigger_reason')
            event['proactive_state'] = proactive_state
            event['behavior_profile'] = behavior_profile
        if event and companion_name:
            event['companion'] = companion_name

        if event and event['type'] != recent_same_type:
            event['tick'] = self.state.tick_count
            event['at'] = self.state.last_tick_at
            # Once the durable proactive policy service is bound, legacy
            # relationship behavior remains presentation-only and cannot emit
            # a second, ungoverned proactive opportunity source.
            if not self._proactive_policy_authority and self._emit_opportunity_job(event):
                self.state.behavior_events.append(event)
                self.state.behavior_events = self.state.behavior_events[-20:]
            self.state.last_relationship_snapshot = {
                **(self.state.last_relationship_snapshot or {}),
                'proactive_state': proactive_state,
                'behavior_profile': behavior_profile,
            }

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
                matches = existing.get('request_id') == request_id
                if matches:
                    self._publish_proactive_behavior(existing)
                return matches
        goal_id = self.register_goal(
            kind=str(event.get('type') or 'proactive'),
            due_at=time.time(),
            priority=self._goal_priority(event),
            expires_at=None,
            payload={'trigger_reason': event.get('trigger_reason')},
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

    def _persist_companion_state(self):
        companion = self._companion_provider() if self._companion_provider else None
        if not self._companion_persist or not isinstance(companion, dict) or not companion.get('id'):
            return
        self._companion_persist(str(companion['id']), {
            'emotion_state': self.state.persona['mood'],
            'affinity_state': float(self.state.persona['affinity']),
            'energy_state': float(self.state.persona['energy']),
        })

    async def _persist_relationship_memory_nonblocking(self):
        if not self._relationship_memory_writer or self.state.tick_count % 5 != 0:
            return
        try:
            await asyncio.to_thread(self._persist_relationship_memory)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Failed to persist heartbeat relationship memory")

    def _persist_relationship_memory(self):
        companion = self._companion_provider() if self._companion_provider else None
        if not self._relationship_memory_writer or not isinstance(companion, dict) or not companion.get('id'):
            return
        if self.state.tick_count % 5 != 0:
            return
        previous = self.state.last_relationship_snapshot or {}
        current = {
            'mood': self.state.persona['mood'],
            'affinity': float(self.state.persona['affinity']),
            'energy': float(self.state.persona['energy']),
        }
        event_kind = 'state_snapshot'
        if previous:
            if previous.get('mood') != current['mood']:
                event_kind = 'mood_shift'
            elif current['affinity'] - float(previous.get('affinity', current['affinity'])) >= 0.05:
                event_kind = 'trust_shift'
            elif current['energy'] <= 0.35:
                event_kind = 'care_signal'
        self._relationship_memory_writer({
            'text': f"結崎 {companion.get('name', companion.get('id'))} 产生了一次关系事件: kind={event_kind}, mood={current['mood']}, affinity={current['affinity']:.3f}, energy={current['energy']:.3f}",
            'kind': event_kind,
            'source_id': str(companion['id']),
            'evidence': current,
            'type': 'event',
            'layer': 'profile',
            'importance': 0.85,
            'metadata': {
                'source': 'profile',
                'companion_id': companion.get('id'),
                'event_type': 'relationship_state',
                'relationship_event': {
                    'kind': event_kind,
                    'mood': current['mood'],
                    'affinity': current['affinity'],
                    'energy': current['energy'],
                },
            },
        })
        self.state.last_relationship_snapshot = current
