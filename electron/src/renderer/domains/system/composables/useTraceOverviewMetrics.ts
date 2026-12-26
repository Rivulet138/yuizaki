import { computed, type Ref } from 'vue'
import { t } from '@/i18n'
import type { AgentTraceSnapshot, ExperienceMetricsSnapshot, RuntimeLoopRecord, ScheduleTask } from '@/../shared/agent'
import { normalizeStatus, type TraceGroup } from '../agentTraceProjection'
import { stageLabel } from './useAgentTraceRuntimeProjection'

const primaryExperienceMetricKeys = new Set([
  'asr_final', 'llm_first_token', 'tts_first_chunk', 'playback_start', 'visual_analysis',
])

export function useTraceOverviewMetrics(options: {
  agentTrace: Ref<AgentTraceSnapshot | null>
  traceGroups: Ref<TraceGroup[]>
  filteredTraceGroups: Ref<TraceGroup[]>
  runtimeLoops: Ref<RuntimeLoopRecord[]>
  lastLoopStage: Ref<string | null | undefined>
  schedules: Ref<ScheduleTask[]>
  experienceMetrics: Ref<ExperienceMetricsSnapshot | null>
}) {
  const { agentTrace, traceGroups, filteredTraceGroups, runtimeLoops, lastLoopStage, schedules, experienceMetrics } = options
  const failedStepCount = computed(() => (agentTrace.value?.steps || []).filter(step => normalizeStatus(step.status) === 'error').length)
  const enabledScheduleCount = computed(() => schedules.value.filter(task => task.enabled).length)
  const traceMetrics = computed(() => [
    { label: t('trace.metric.runs'), value: traceGroups.value.length, desc: t('trace.metric.matched', { count: filteredTraceGroups.value.length }), tone: 'blue' as const },
    { label: t('trace.metric.steps'), value: agentTrace.value?.steps?.length || 0, desc: t('trace.metric.failed', { count: failedStepCount.value }), tone: failedStepCount.value ? 'rose' as const : 'emerald' as const },
    { label: t('trace.type.runtimeLoop'), value: runtimeLoops.value.length, desc: lastLoopStage.value ? t('trace.metric.latestStage', { stage: stageLabel(lastLoopStage.value) }) : t('trace.metric.noLoop'), tone: 'amber' as const },
    { label: t('trace.schedules.title'), value: schedules.value.length, desc: t('trace.metric.enabled', { count: enabledScheduleCount.value }), tone: 'emerald' as const },
  ])
  const experienceMetricDefinitions = computed(() => [
    { key: 'speech_start_confirmed', label: t('trace.latency.speechStartConfirmed') },
    { key: 'speech_end', label: t('trace.latency.speechEnd') },
    { key: 'asr_final', label: t('trace.latency.asrFinal') },
    { key: 'llm_request', label: t('trace.latency.llmRequest') },
    { key: 'llm_first_token', label: t('trace.latency.llmFirstToken') },
    { key: 'llm_first_sentence', label: t('trace.latency.llmFirstSentence') },
    { key: 'tts_ready_wait', label: t('trace.latency.ttsReadyWait') },
    { key: 'tts_first_chunk', label: t('trace.latency.ttsFirstChunk') },
    { key: 'playback_start', label: t('trace.latency.playbackStart') },
    { key: 'voice_to_playback', label: t('trace.latency.voiceToPlayback') },
    { key: 'interrupt_ack', label: t('trace.latency.interruptAck') },
    { key: 'realtime_connect', label: t('trace.latency.realtimeConnect') },
    { key: 'realtime_speech_to_response', label: t('trace.latency.realtimeSpeechToResponse') },
    { key: 'realtime_speech_to_playback', label: t('trace.latency.realtimeSpeechToPlayback') },
    { key: 'realtime_interrupt_ack', label: t('trace.latency.realtimeInterruptAck') },
    { key: 'realtime_playback_stop', label: t('trace.latency.realtimePlaybackStop') },
    { key: 'realtime_playback_recovery', label: t('trace.experience.playbackRecovery') },
    { key: 'realtime_provider_cancel', label: t('trace.latency.realtimeProviderCancel') },
    { key: 'visual_analysis', label: t('trace.latency.visualAnalysis') },
  ] as const)
  const experienceLatencyMetrics = computed(() => experienceMetricDefinitions.value.map((definition) => {
    const summary = experienceMetrics.value?.latency[definition.key]
    return { ...definition, p50: summary?.p50_ms ?? null, p95: summary?.p95_ms ?? null, samples: summary?.samples ?? 0 }
  }))
  const primaryExperienceMetrics = computed(() => experienceLatencyMetrics.value.filter(metric => primaryExperienceMetricKeys.has(metric.key)))
  const secondaryExperienceMetrics = computed(() => experienceLatencyMetrics.value.filter(metric => !primaryExperienceMetricKeys.has(metric.key)))

  return { traceMetrics, primaryExperienceMetrics, secondaryExperienceMetrics }
}
