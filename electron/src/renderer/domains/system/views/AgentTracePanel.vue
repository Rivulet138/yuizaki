<template>
  <PanelShell :title="t('trace.title')" tone="admin">
    <template #actions>
      <el-button size="small" plain :disabled="!selectedTrace" @click="downloadDiagnosticBundle">{{ t('trace.action.exportDiagnostic') }}</el-button>
      <el-button size="small" plain :loading="refreshLoading" @click="refreshAll">{{ t('trace.action.refresh') }}</el-button>
    </template>
    <div class="trace-console">
      <nav class="trace-view-nav" :aria-label="t('trace.viewNavAria')" role="tablist">
        <button
          v-for="view in traceViews"
          :key="view.id"
          type="button"
          role="tab"
          class="trace-view-button"
          :class="{ active: activeTraceView === view.id }"
          :aria-selected="activeTraceView === view.id"
          @click="activeTraceView = view.id"
        >
          {{ view.label }}
        </button>
      </nav>

      <TraceOverviewPanel
        v-show="activeTraceView === 'status'"
        :metrics="traceMetrics"
        :primary-latency-metrics="primaryExperienceMetrics"
        :secondary-latency-metrics="secondaryExperienceMetrics"
        :experience-metrics="experienceMetrics"
      />

      <CompanionJobsPanel
        v-show="activeTraceView === 'jobs'"
        :jobs="companionJobs"
        :active-count="activeCompanionJobs.length"
        :loading="companionRuntimeRequest.loading"
        :load-error="companionRuntimeRequest.error"
        :retrying-ids="retryingJobIds"
        :rechecking-ids="recheckingJobIds"
        :cancelling-ids="cancellingJobIds"
        :title="companionJobTitle"
        :tag-type="companionJobTagType"
        :status-label="companionJobStatusLabel"
        :progress="companionJobProgress"
        :result-summary="companionJobResultSummary"
        :cancellation-label="toolCancellationLabel"
        :outcome="companionJobOutcome"
        :evidence="companionJobEvidence"
        :failure-evidence="failureEvidenceLines"
        :duration="companionJobDuration"
        :can-resume="canResumeCompanionJob"
        :can-retry="canRetryCompanionJob"
        :can-confirm-unknown-effect="canConfirmUnknownEffectRetry"
        :can-recheck="canRecheckCompanionJob"
        :can-cancel="canCancelCompanionJob"
        @resume="resumeCompanionJob"
        @retry="retryCompanionJob"
        @confirm-unknown-effect="confirmUnknownEffectRetry"
        @recheck="recheckCompanionJob"
        @cancel="cancelCompanionJob"
      />

      <section v-show="activeTraceView === 'jobs'" class="runtime-strip panel-card">
        <div class="section-header compact">
          <div>
                <h3>{{ t('trace.loopStages.title') }}</h3>
          </div>
        </div>
        <div class="loop-stages" :aria-label="t('trace.loopStages.aria')">
          <div
            v-for="stage in runtimeStageOrder"
            :key="stage"
            class="loop-stage"
            :class="{ active: lastLoopStage === stage, done: loopStagesDone.includes(stage) }"
            :title="stage"
          >
            <span>{{ stageLabel(stage) }}</span>
          </div>
        </div>
      </section>

      <div v-show="activeTraceView === 'schedules' || activeTraceView === 'traces'" class="trace-layout single-view">
        <ScheduleManagementPanel
          v-show="activeTraceView === 'schedules'"
          :schedules="schedules"
          :loading="schedulesRequest.loading"
          :load-error="schedulesRequest.error"
          :schedule-form="scheduleForm"
          :mutation-error="scheduleMutationError"
          :create-once-loading="createOnceScheduleRequest.loading"
          :create-interval-loading="createIntervalScheduleRequest.loading"
          :create-loading="createScheduleLoading"
          :removing-ids="removingScheduleIds"
          :running-ids="runningScheduleIds"
          :cancelling-ids="cancellingScheduleIds"
          :is-busy="isScheduleBusy"
          :is-active="isScheduleActive"
          :is-retryable="isScheduleRetryable"
          :mode-label="scheduleModeLabel"
          :status-label="scheduleStatusLabel"
          :status-tag-type="statusTagType"
          :format-date-time="formatDateTime"
          @toggle="toggleScheduleItem"
          @run-now="runScheduleItemNow"
          @cancel="cancelScheduleItem"
          @remove="removeScheduleItem"
          @create-once="submitOnceSchedule"
          @create-interval="submitIntervalSchedule"
        />

        <main v-show="activeTraceView === 'traces'" class="trace-browser panel-card">
          <TraceRunListPanel
            :active-filter-label="activeTraceFilterLabel"
            :unlinked-count="unlinkedTraceCount"
            :loading="agentTraceRequest.loading"
            :load-error="agentTraceRequest.error"
            :groups="filteredTraceGroups"
            :selected-request-id="selectedTrace?.requestId || null"
            :trace-search="traceSearch"
            :trace-filter="traceFilter"
            :status-filter="statusFilter"
            :status-tag-type="statusTagType"
            :status-label="statusLabel"
            :format-time="formatTime"
            @update:trace-search="traceSearch = $event"
            @update:trace-filter="traceFilter = $event"
            @update:status-filter="statusFilter = $event"
            @select="selectedTraceId = $event"
          />

          <TraceRunDetail
            :selected-trace="selectedTrace"
            :normalize-status="normalizeStatus"
            :status-tag-type="statusTagType"
            :status-label="statusLabel"
            :format-step-condition="formatStepCondition"
            :format-args="formatArgs"
            :stage-label="stageLabel"
            :format-time="formatTime"
            :trace-type-label="traceTypeLabel"
          />
        </main>
      </div>
    </div>
  </PanelShell>
</template>

<script setup lang="ts">
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import PanelShell from '@/shared/components/panel/PanelShell.vue'
import { t } from '@/i18n'
import ScheduleManagementPanel from './ScheduleManagementPanel.vue'
import TraceRunDetail from './TraceRunDetail.vue'
import CompanionJobsPanel from './CompanionJobsPanel.vue'
import TraceRunListPanel from './TraceRunListPanel.vue'
import TraceOverviewPanel from './TraceOverviewPanel.vue'
import { useAgentTraceGroups } from '../composables/useAgentTraceGroups'
import { runtimeStageOrder, stageLabel, useAgentTraceRuntimeProjection } from '../composables/useAgentTraceRuntimeProjection'
import { useAgentTraceFilters } from '../composables/useAgentTraceFilters'
import { useScheduleManagement } from '../composables/useScheduleManagement'
import { useCompanionJobActions } from '../composables/useCompanionJobActions'
import { useCompanionJobCancellation } from '../composables/useCompanionJobCancellation'
import {
  companionJobDuration, companionJobEvidence, companionJobOutcome, companionJobProgress,
  companionJobResultSummary, companionJobStatusLabel, companionJobTagType, companionJobTitle,
  failureEvidenceLines, scheduleModeLabel, scheduleStatusLabel, traceTypeLabel,
} from '../agentTracePresentation'
import { useSystemDomain } from '../composables/useSystemDomain'
import { createRedactedDiagnosticBundle, serializeRedactedDiagnosticBundle } from '@/app/runtime/companionDiagnosticExport'
import {
  formatArgs,
  formatDateTime,
  formatStepCondition,
  formatTime,
  normalizeStatus,
  statusLabel,
  statusTagType,
} from '../agentTraceProjection'

type TraceViewId = 'status' | 'jobs' | 'schedules' | 'traces'
const systemDomain = useSystemDomain()
const {
  schedules,
  agentTrace,
  companionRuntime,
  experienceMetrics,
  schedulesRequest,
  agentTraceRequest,
  companionRuntimeRequest,
  experienceMetricsRequest,
  createOnceScheduleRequest,
  createIntervalScheduleRequest,
  loadSchedules,
  loadAgentTrace,
  loadCompanionRuntime,
  loadExperienceMetrics,
} = systemDomain

const {
  scheduleForm, removingScheduleIds, runningScheduleIds, cancellingScheduleIds,
  isScheduleBusy, isScheduleActive, isScheduleRetryable, createScheduleLoading, scheduleMutationError,
  submitOnceSchedule, submitIntervalSchedule, removeScheduleItem, toggleScheduleItem, runScheduleItemNow, cancelScheduleItem,
} = useScheduleManagement(systemDomain)
// Labels resolve at render time so a locale switch re-labels the tabs.
const traceViews = computed<Array<{ id: TraceViewId; label: string }>>(() => [
  { id: 'status', label: t('trace.nav.status') },
  { id: 'jobs', label: t('trace.jobs.title') },
  { id: 'schedules', label: t('trace.schedules.title') },
  { id: 'traces', label: t('trace.nav.traces') },
])
const activeTraceView = ref<TraceViewId>('jobs')

const retryingJobIds = ref(new Set<string>())
const recheckingJobIds = ref(new Set<string>())

const {
  resumeCompanionJob, retryCompanionJob, recheckCompanionJob, confirmUnknownEffectRetry,
  canResumeCompanionJob, canRetryCompanionJob, canConfirmUnknownEffectRetry, canRecheckCompanionJob,
} = useCompanionJobActions({
  domain: systemDomain,
  retryingIds: retryingJobIds,
  recheckingIds: recheckingJobIds,
})

const { runtimeLoops, lastLoopStage, loopStagesDone, companionJobs, activeCompanionJobs } = useAgentTraceRuntimeProjection(agentTrace, companionRuntime)
const { cancelCompanionJob, cancellingJobIds, toolCancellationLabel, canCancelCompanionJob } = useCompanionJobCancellation({ domain: systemDomain, jobs: companionJobs })

const downloadDiagnosticBundle = () => {
  if (!selectedTrace.value) return
  const relatedJobs = companionJobs.value.filter(job => job.requestId === selectedTrace.value?.requestId)
  const bundle = createRedactedDiagnosticBundle({
    trace: selectedTrace.value,
    jobs: relatedJobs,
  })
  const serialized = serializeRedactedDiagnosticBundle(bundle)
  if (!serialized.ok) {
    ElMessage.error(t('trace.message.diagnosticBlocked'))
    return
  }
  const blob = new Blob([serialized.json], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `yuizaki-diagnostic-${Date.now()}.json`
  anchor.click()
  URL.revokeObjectURL(url)
  ElMessage.success(t('trace.message.diagnosticExported'))
}

const { unlinkedTraceCount, traceGroups } = useAgentTraceGroups(agentTrace)

const { traceSearch, traceFilter, statusFilter, selectedTraceId, filteredTraceGroups, selectedTrace, activeTraceFilterLabel } = useAgentTraceFilters(traceGroups)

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
  return {
    ...definition,
    p50: summary?.p50_ms ?? null,
    p95: summary?.p95_ms ?? null,
    samples: summary?.samples ?? 0,
  }
}))
const primaryExperienceMetricKeys = new Set([
  'asr_final',
  'llm_first_token',
  'tts_first_chunk',
  'playback_start',
  'visual_analysis',
])
const primaryExperienceMetrics = computed(() => (
  experienceLatencyMetrics.value.filter(metric => primaryExperienceMetricKeys.has(metric.key))
))
const secondaryExperienceMetrics = computed(() => (
  experienceLatencyMetrics.value.filter(metric => !primaryExperienceMetricKeys.has(metric.key))
))

const failedStepCount = computed(() => (agentTrace.value?.steps || []).filter(step => normalizeStatus(step.status) === 'error').length)
const enabledScheduleCount = computed(() => schedules.value.filter(task => task.enabled).length)
const refreshLoading = computed(() => (
  schedulesRequest.loading
  || agentTraceRequest.loading
  || experienceMetricsRequest.loading
  || companionRuntimeRequest.loading
))
const refreshAll = async () => {
  await Promise.all([
    loadSchedules(),
    loadAgentTrace(),
    loadExperienceMetrics(),
    loadCompanionRuntime(),
  ])
}
onMounted(() => {
  void loadSchedules()
  void loadAgentTrace()
  void loadExperienceMetrics()
  void loadCompanionRuntime()
})

</script>

<style scoped src="./AgentTracePanel.css"></style>
