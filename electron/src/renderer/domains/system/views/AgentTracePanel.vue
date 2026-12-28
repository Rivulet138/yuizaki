<template>
  <PanelShell :title="t('trace.title')" tone="admin">
    <template #actions>
      <el-button v-if="activeTraceView === 'traces'" size="small" plain :disabled="!selectedTrace || refreshLoading" @click="downloadDiagnosticBundle">{{ t('trace.action.exportDiagnostic') }}</el-button>
      <el-button size="small" plain :loading="refreshLoading" @click="pageLifecycle.reload">{{ t('trace.action.refresh') }}</el-button>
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
          @click="selectTraceView(view.id)"
        >
          {{ view.label }}
        </button>
      </nav>

      <AsyncState v-if="activeTraceView === 'status'" :loading="refreshLoading" :error="statusRefreshError" @retry="pageLifecycle.reload">
        <TraceOverviewPanel
          :metrics="traceMetrics"
          :primary-latency-metrics="primaryExperienceMetrics"
          :secondary-latency-metrics="secondaryExperienceMetrics"
          :experience-metrics="experienceMetrics"
        />
      </AsyncState>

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
import { computed, ref, watch } from 'vue'
import { usePanelLifecycle } from '@/app/composables/usePanelLifecycle'
import { usePanelView } from '@/navigation/usePanelView'
import { ElMessage } from 'element-plus'
import PanelShell from '@/shared/components/panel/PanelShell.vue'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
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
import { useTraceOverviewMetrics } from '../composables/useTraceOverviewMetrics'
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
const { activeView: activeTraceView, selectView: selectTraceView, isCurrentPanel } = usePanelView('agent-trace', traceViews, 'jobs')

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

const {
  traceMetrics,
  primaryExperienceMetrics,
  secondaryExperienceMetrics,
} = useTraceOverviewMetrics({
  agentTrace,
  traceGroups,
  filteredTraceGroups,
  runtimeLoops,
  lastLoopStage,
  schedules,
  experienceMetrics,
})

const refreshLoading = computed(() => {
  if (activeTraceView.value === 'schedules') return schedulesRequest.loading
  if (activeTraceView.value === 'status') return schedulesRequest.loading || agentTraceRequest.loading || experienceMetricsRequest.loading
  return agentTraceRequest.loading || companionRuntimeRequest.loading
})
const statusRefreshError = computed(() => schedulesRequest.error || agentTraceRequest.error || experienceMetricsRequest.error)
const loadView = (view: TraceViewId) => {
  if (view === 'schedules') return loadSchedules()
  if (view === 'status') return Promise.all([loadSchedules(), loadAgentTrace(), loadExperienceMetrics()])
  // Jobs use loop stages; Traces uses related job evidence for export.
  return Promise.all([loadAgentTrace(), loadCompanionRuntime()])
}
const pageLifecycle = usePanelLifecycle(() => loadView(activeTraceView.value))
watch(activeTraceView, (view) => {
  if (isCurrentPanel() && pageLifecycle.active.value) return loadView(view)
})

</script>

<style scoped src="./AgentTracePanel.css"></style>
