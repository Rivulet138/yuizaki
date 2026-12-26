<template>
  <section class="jobs-panel panel-card">
    <div class="section-header compact">
      <div><h3>{{ t('trace.jobs.title') }}</h3></div>
      <div class="job-summary">
        <el-tag size="small" type="success" effect="plain">{{ t('trace.jobs.activeCount', { count: activeCount }) }}</el-tag>
        <el-tag size="small" type="info" effect="plain">{{ t('trace.jobs.recordCount', { count: jobs.length }) }}</el-tag>
      </div>
    </div>
    <AsyncState :loading="loading" :error="loadError" :show-retry="false">
      <div v-if="jobs.length" class="job-list">
        <article v-for="job in jobs" :key="job.jobId" class="job-card">
          <div class="job-card-main">
            <div class="job-title-row">
              <strong>{{ title(job) }}</strong>
              <el-tag size="small" :type="tagType(job)" effect="light">{{ statusLabel(job) }}</el-tag>
            </div>
            <div class="tag-row">
              <el-tag v-if="job.runId" size="small" type="primary" effect="plain">{{ t('trace.runTag', { id: job.runId }) }}</el-tag>
              <el-tag v-if="job.data?.goalId" size="small" type="success" effect="plain">{{ t('trace.goalTag', { id: String(job.data.goalId) }) }}</el-tag>
              <el-tag v-if="job.data?.phase" size="small" type="warning" effect="plain">{{ String(job.data.phase) }}</el-tag>
            </div>
            <el-progress v-if="progress(job) !== null" class="job-progress" :percentage="progress(job) || 0" :show-text="false" :status="job.status === 'failed' || job.status === 'unknown_effect' ? 'exception' : undefined" />
            <p v-if="resultSummary(job)" class="job-result">{{ resultSummary(job) }}</p>
            <p v-if="cancellationLabel(job.jobId)" class="job-outcome" role="status">{{ cancellationLabel(job.jobId) }}</p>
            <p v-if="outcome(job)" class="job-outcome">{{ outcome(job) }}</p>
            <ul v-if="evidence(job).length" class="job-evidence" :aria-label="t('trace.jobs.evidenceAria')">
              <li v-for="line in evidence(job)" :key="line">{{ line }}</li>
            </ul>
            <ul v-if="failureEvidence(job).length" class="job-failure-evidence" :aria-label="t('trace.jobs.failureEvidenceAria')">
              <li v-for="line in failureEvidence(job)" :key="line">{{ line }}</li>
            </ul>
            <p v-if="duration(job)" class="job-meta">{{ t('trace.jobs.duration', { duration: duration(job) }) }}</p>
          </div>
          <div class="job-card-actions">
            <el-button v-if="canResume(job)" size="small" type="primary" plain :loading="retryingIds.has(job.jobId)" :disabled="retryingIds.has(job.jobId)" @click="emit('resume', job)">{{ t('trace.jobs.resumeFromFailedStep') }}</el-button>
            <el-button v-if="canRetry(job)" size="small" type="warning" plain :loading="retryingIds.has(job.jobId)" :disabled="retryingIds.has(job.jobId)" @click="emit('retry', job)">{{ t('trace.jobs.retry') }}</el-button>
            <el-button v-if="canConfirmUnknownEffect(job)" size="small" type="danger" plain :loading="retryingIds.has(job.jobId)" :disabled="retryingIds.has(job.jobId)" @click="emit('confirm-unknown-effect', job)">{{ t('trace.jobs.recheckAndRetry') }}</el-button>
            <el-button v-if="canRecheck(job)" size="small" type="info" plain :loading="recheckingIds.has(job.jobId)" :disabled="recheckingIds.has(job.jobId)" @click="emit('recheck', job)">{{ t('trace.jobs.recheck') }}</el-button>
            <el-button v-if="canCancel(job)" size="small" type="warning" plain :loading="cancellingIds.has(job.jobId)" :disabled="cancellingIds.has(job.jobId)" @click="emit('cancel', job)">{{ t('trace.jobs.stop') }}</el-button>
          </div>
        </article>
      </div>
      <el-empty v-else :description="t('trace.jobs.empty')" :image-size="52" />
    </AsyncState>
  </section>
</template>

<script setup lang="ts">
import { ElButton, ElEmpty, ElProgress, ElTag } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/progress/style/css'
import 'element-plus/es/components/tag/style/css'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { toRefs } from 'vue'
import { t } from '@/i18n'
import type { CompanionEventEnvelope } from '@/../shared/companion-event'
import type { TagType } from '../agentTraceProjection'

const props = defineProps<{
  jobs: CompanionEventEnvelope[]
  activeCount: number
  loading: boolean
  loadError: string | null
  retryingIds: Set<string>
  recheckingIds: Set<string>
  cancellingIds: Set<string>
  title: (job: CompanionEventEnvelope) => string
  tagType: (job: CompanionEventEnvelope) => TagType
  statusLabel: (job: CompanionEventEnvelope) => string
  progress: (job: CompanionEventEnvelope) => number | null
  resultSummary: (job: CompanionEventEnvelope) => string | null
  cancellationLabel: (jobId: string) => string | null
  outcome: (job: CompanionEventEnvelope) => string | null
  evidence: (job: CompanionEventEnvelope) => string[]
  failureEvidence: (job: CompanionEventEnvelope) => string[]
  duration: (job: CompanionEventEnvelope) => string
  canResume: (job: CompanionEventEnvelope) => boolean
  canRetry: (job: CompanionEventEnvelope) => boolean
  canConfirmUnknownEffect: (job: CompanionEventEnvelope) => boolean
  canRecheck: (job: CompanionEventEnvelope) => boolean
  canCancel: (job: CompanionEventEnvelope) => boolean
}>()
const emit = defineEmits<{
  resume: [job: CompanionEventEnvelope]
  retry: [job: CompanionEventEnvelope]
  'confirm-unknown-effect': [job: CompanionEventEnvelope]
  recheck: [job: CompanionEventEnvelope]
  cancel: [job: CompanionEventEnvelope]
}>()
const {
  jobs, activeCount, loading, loadError, retryingIds, recheckingIds, cancellingIds,
  title, tagType, statusLabel, progress, resultSummary, cancellationLabel, outcome,
  evidence, failureEvidence, duration, canResume, canRetry, canConfirmUnknownEffect,
  canRecheck, canCancel,
} = toRefs(props)
</script>

<style scoped src="./AgentTracePanel.css"></style>
