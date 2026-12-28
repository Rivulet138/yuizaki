from __future__ import annotations

import asyncio
import logging
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from threading import Lock
from typing import Any

from ..agent.companion_events import CompanionJobEventLog
from .companion_policy import (
    apply_behavior_modifiers,
    build_base_behavior_event,
    build_behavior_profile,
    evaluate_proactive_policy,
)
from .heartbeat_goal_store import HeartbeatGoalStore
from .heartbeat_goals import HeartbeatGoalMixin
from .heartbeat_opportunities import HeartbeatOpportunityMixin

logger = logging.getLogger(__name__)
DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 60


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


class HeartbeatScheduler(HeartbeatOpportunityMixin, HeartbeatGoalMixin):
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
            await self._tick()

    async def _tick(self) -> None:
        workspace_id = self._workspace_id_provider() if self._workspace_id_provider else 'default'
        companion = self._companion_provider(workspace_id) if self._companion_provider else None
        scope = {'workspace_id': workspace_id, 'companion_id': companion.get('id') if isinstance(companion, dict) else None}
        previous = self.state.last_relationship_snapshot or {}
        if any(previous.get(key) != value for key, value in scope.items()):
            self.state.persona = {'mood': 'neutral', 'energy': 1.0, 'affinity': 0.5}
            self.state.last_relationship_snapshot = dict(scope)
        self.state.tick_count += 1
        self.state.last_tick_at = datetime.now(UTC).isoformat().replace('+00:00', 'Z')
        self._sync_companion_defaults(companion)
        self._update_persona_state()
        self._emit_behavior_events(scope, companion)
        self._persist_companion_state(companion)
        self.state.events = [*self.state.events[-49:], {
            **scope,
            'tick': self.state.tick_count,
            'at': self.state.last_tick_at,
            'persona': dict(self.state.persona),
        }]
        await self._persist_relationship_memory_nonblocking(workspace_id, companion)

    def _sync_companion_defaults(self, companion: Any):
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

    def _emit_behavior_events(self, scope: dict[str, Any], companion: Any):
        mood = self.state.persona['mood']
        companion_name = companion.get('name') if isinstance(companion, dict) else None
        temperament = companion.get('temperament') if isinstance(companion, dict) else None
        attachment_style = companion.get('attachment_style') if isinstance(companion, dict) else None
        support_style = companion.get('support_style') if isinstance(companion, dict) else None
        event: dict[str, Any] | None = None
        recent_same_type = next((
            item['type'] for item in reversed(self.state.behavior_events)
            if all(item.get(key) == value for key, value in scope.items())
        ), None)
        latest_trace = self._trace_provider() if self._trace_provider else None
        if not isinstance(latest_trace, dict) or latest_trace.get('workspace_id') != scope['workspace_id']:
            latest_trace = {}
        trace_layers = latest_trace.get('layers', [])
        recall_count = int(latest_trace.get('recall_count', 0))
        relationship_history = (
            self._relationship_history_provider(scope['workspace_id'], scope['companion_id'])
            if self._relationship_history_provider and scope['companion_id'] else []
        )
        recent_kinds = [
            str(kind)
            for item in relationship_history
            if isinstance(item, dict)
            for kind in [item.get('kind')]
            if kind
        ]
        relationship_summary = self._relationship_summary_provider(relationship_history) if self._relationship_summary_provider else {}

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
            event.update(scope)
            event['tick'] = self.state.tick_count
            event['at'] = self.state.last_tick_at
            # Once the durable proactive policy service is bound, legacy
            # relationship behavior remains presentation-only and cannot emit
            # a second, ungoverned proactive opportunity source.
            if not self._proactive_policy_authority and self._emit_opportunity_job(event, workspace_id=scope['workspace_id']):
                self.state.behavior_events.append(event)
                self.state.behavior_events = self.state.behavior_events[-20:]
            self.state.last_relationship_snapshot = {
                **(self.state.last_relationship_snapshot or {}),
                'proactive_state': proactive_state,
                'behavior_profile': behavior_profile,
            }

    def _persist_companion_state(self, companion: Any):
        if not self._companion_persist or not isinstance(companion, dict) or not companion.get('id'):
            return
        self._companion_persist(str(companion['id']), {
            'emotion_state': self.state.persona['mood'],
            'affinity_state': float(self.state.persona['affinity']),
            'energy_state': float(self.state.persona['energy']),
        })

    async def _persist_relationship_memory_nonblocking(self, workspace_id: str, companion: Any):
        if not self._relationship_memory_writer or self.state.tick_count % 5 != 0:
            return
        try:
            await asyncio.to_thread(self._persist_relationship_memory, workspace_id, companion)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Failed to persist heartbeat relationship memory")

    def _persist_relationship_memory(self, workspace_id: str, companion: Any):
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
        if 'mood' in previous:
            if previous.get('mood') != current['mood']:
                event_kind = 'mood_shift'
            elif current['affinity'] - float(previous.get('affinity', current['affinity'])) >= 0.05:
                event_kind = 'trust_shift'
            elif current['energy'] <= 0.35:
                event_kind = 'care_signal'
        writer = self._relationship_memory_writer
        bind_workspace = getattr(writer, 'for_workspace', None)
        if callable(bind_workspace):
            current_companion = self._companion_provider(workspace_id) if self._companion_provider else None
            if not isinstance(current_companion, dict) or current_companion.get('id') != companion['id']:
                return
            writer = bind_workspace(workspace_id)
        writer({
            'workspace_id': workspace_id,
            'scope': 'workspace',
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
        self.state.last_relationship_snapshot = {**previous, **current}
