import { computed, type Ref } from 'vue'
import { t } from '@/i18n'
import type { AgentTraceSnapshot, CompanionRuntimeSnapshot, RuntimeLoopRecord } from '@/../shared/agent'
import type { CompanionEventEnvelope } from '@/../shared/companion-event'
import { isTerminalCompanionJob } from '@/app/runtime/companionJobProjection'

export const runtimeStageOrder = ['observe', 'interpret', 'recall', 'decide', 'ask_act', 'reflect', 'update_relationship'] as const

export function stageLabel(stage?: string | null) {
  const value = String(stage || '')
  return runtimeStageOrder.includes(value as typeof runtimeStageOrder[number]) ? t(`trace.stage.${value}`) : value
}

export function useAgentTraceRuntimeProjection(
  agentTrace: Ref<AgentTraceSnapshot | null>,
  companionRuntime: Ref<CompanionRuntimeSnapshot | null>,
) {
  const runtimeLoops = computed<RuntimeLoopRecord[]>(() => {
    const raw = agentTrace.value?.runtime_loop || []
    return Array.isArray(raw) ? raw : []
  })
  const sortedRuntimeLoops = computed(() => [...runtimeLoops.value].sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || '')))
  const lastLoopStage = computed(() => sortedRuntimeLoops.value.length ? sortedRuntimeLoops.value[sortedRuntimeLoops.value.length - 1].stage : '')
  const loopStagesDone = computed(() => Array.from(new Set(runtimeLoops.value.map(loop => loop.stage).filter(Boolean))))

  const companionJobs = computed<CompanionEventEnvelope[]>(() => {
    const latest = new Map<string, CompanionEventEnvelope>()
    for (const event of companionRuntime.value?.jobs?.events || []) {
      const previous = latest.get(event.jobId)
      if (!previous || event.revision > previous.revision || (event.revision === previous.revision && event.timestamp > previous.timestamp)) {
        latest.set(event.jobId, event)
      }
    }
    return [...latest.values()].sort((a, b) => b.timestamp - a.timestamp)
  })
  const activeCompanionJobs = computed(() => companionJobs.value.filter(job => !isTerminalCompanionJob(job.status)))

  return { runtimeLoops, lastLoopStage, loopStagesDone, companionJobs, activeCompanionJobs }
}
