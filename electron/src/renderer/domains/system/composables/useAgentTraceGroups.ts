import { computed, type Ref } from 'vue'
import type { AgentTraceSnapshot } from '@/../shared/agent'
import { t } from '@/i18n'
import {
  fallbackTraceRequestId, inferGroupStatus, stepDisplayFromExecution,
  traceEntryFromPlanner, traceEntryFromRuntimeLoop, traceEntryFromScheduler, traceEntryFromStep,
  type TraceEntry, type TraceGroup,
} from '../agentTraceProjection'

export function useAgentTraceGroups(agentTrace: Ref<AgentTraceSnapshot | null>) {
  const unlinkedTraceCount = computed(() => {
    const snapshot = agentTrace.value
    if (!snapshot) return 0
    return [ ...(snapshot.planner || []), ...(snapshot.steps || []), ...(snapshot.scheduler || []), ...(snapshot.runtime_loop || []) ]
      .filter(item => !item.request_id).length
  })

  const traceGroups = computed<TraceGroup[]>(() => {
    const snapshot = agentTrace.value
    if (!snapshot) return []
    const map = new Map<string, TraceGroup>()
    const ensureGroup = (requestId: string) => {
      if (!map.has(requestId)) map.set(requestId, {
        requestId, planner: 0, steps: 0, scheduler: 0, runtimeLoop: 0,
        entries: [], stepChain: [], runtimeLoopEntries: [], schedulerEntries: [],
        status: 'pending', summary: t('trace.noSummary'), firstTimestamp: '', lastTimestamp: '', ownerRoles: [],
        conversationId: undefined, operationId: undefined, turnId: undefined, runId: undefined,
      })
      return map.get(requestId)!
    }
    const addEntry = (group: TraceGroup, entry: TraceEntry) => {
      group.entries.push(entry)
      if (!group.firstTimestamp || entry.timestamp < group.firstTimestamp) group.firstTimestamp = entry.timestamp
      if (!group.lastTimestamp || entry.timestamp > group.lastTimestamp) group.lastTimestamp = entry.timestamp
      const role = entry.owner_agent_role || entry.agent_role
      if (role && !group.ownerRoles.includes(role)) group.ownerRoles.push(role)
    }

    for (const [index, item] of (snapshot.planner || []).entries()) {
      const group = ensureGroup(item.request_id || fallbackTraceRequestId('planner', index, item.timestamp, item.goal))
      group.planner += 1
      group.summary = item.goal || group.summary
      addEntry(group, traceEntryFromPlanner(item))
    }
    for (const [index, item] of (snapshot.steps || []).entries()) {
      const group = ensureGroup(item.request_id || fallbackTraceRequestId('steps', index, item.timestamp, item.title || item.step_id))
      group.steps += 1
      const entry = traceEntryFromStep(item)
      addEntry(group, entry)
      if (item.step_id && item.title) group.stepChain.push(stepDisplayFromExecution(item))
    }
    for (const [index, item] of (snapshot.scheduler || []).entries()) {
      const group = ensureGroup(item.request_id || fallbackTraceRequestId('scheduler', index, item.timestamp, item.task_name))
      group.scheduler += 1
      group.summary = item.task_name || item.summary || group.summary
      const entry = traceEntryFromScheduler(item)
      addEntry(group, entry)
      group.schedulerEntries.push(entry)
    }
    for (const [index, item] of (snapshot.runtime_loop || []).entries()) {
      const group = ensureGroup(item.request_id || fallbackTraceRequestId('runtime_loop', index, item.timestamp, item.summary || item.stage))
      group.runtimeLoop += 1
      group.summary = item.summary || group.summary
      const entry = traceEntryFromRuntimeLoop(item)
      addEntry(group, entry)
      group.runtimeLoopEntries.push(entry)
    }
    for (const group of map.values()) {
      const identity = group.entries.find(entry => entry.conversation_id || entry.operation_id || entry.turn_id || entry.run_id)
      group.conversationId = identity?.conversation_id
      group.operationId = identity?.operation_id
      group.turnId = identity?.turn_id
      group.runId = identity?.run_id
      group.status = inferGroupStatus(group)
      group.entries.sort((a, b) => a.timestamp.localeCompare(b.timestamp))
      group.stepChain.sort((a, b) => a.step_id.localeCompare(b.step_id))
    }
    return [...map.values()].sort((a, b) => b.lastTimestamp.localeCompare(a.lastTimestamp))
  })
  return { unlinkedTraceCount, traceGroups }
}
