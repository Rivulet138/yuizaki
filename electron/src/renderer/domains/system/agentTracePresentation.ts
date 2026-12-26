import { t } from '@/i18n'
import { isTerminalCompanionJob, projectCompanionJob } from '@/app/runtime/companionJobProjection'
import type { CompanionEventEnvelope } from '@/../shared/companion-event'
import { statusLabel, type TagType } from './agentTraceProjection'

export function companionJobTitle(job: CompanionEventEnvelope) {
  return projectCompanionJob(job).title
}

export function companionJobProgress(job: CompanionEventEnvelope) {
  const value = projectCompanionJob(job).progress
  return value === null ? null : Math.round(value * 100)
}

export function companionJobResultSummary(job: CompanionEventEnvelope) {
  return projectCompanionJob(job).resultSummary
}

export function companionJobDuration(job: CompanionEventEnvelope) {
  const value = projectCompanionJob(job).durationMs
  if (value === null) return ''
  return value >= 1000 ? t('trace.duration.seconds', { value: (value / 1000).toFixed(1) }) : t('trace.duration.milliseconds', { value: Math.round(value) })
}

export function scheduleModeLabel(mode?: string | null) {
  const labels: Record<string, string> = { once: t('trace.schedules.createOnce'), interval: t('trace.schedules.createInterval'), scheduled: t('trace.schedules.modeScheduled') }
  const value = String(mode || '')
  return labels[value] || value || t('trace.schedules.modeScheduled')
}

export function scheduleStatusLabel(status?: string | null) {
  const value = String(status || '')
  const labels: Record<string, string> = {
    pending: t('trace.status.pending'), queued: t('trace.scheduleStatus.queued'), running: t('trace.scheduleStatus.running'),
    success: t('trace.scheduleStatus.success'), completed: t('trace.scheduleStatus.completed'),
    error: t('trace.status.failed'), failed: t('trace.status.failed'), cancelled: t('trace.status.cancelled'),
    interrupted: t('trace.scheduleStatus.interrupted'), partial: t('trace.scheduleStatus.partial'),
  }
  return labels[value] || statusLabel(value)
}

export function traceTypeLabel(type?: string | null) {
  const labels: Record<string, string> = {
    planner: t('trace.type.planner'), steps: t('trace.type.steps'), scheduler: t('trace.schedules.title'), runtime_loop: t('trace.type.runtimeLoop'),
  }
  const value = String(type || '')
  return labels[value] || value || t('trace.runRecord')
}

export function companionJobOutcome(job: CompanionEventEnvelope) {
  return projectCompanionJob(job).error
}

export function failureEvidenceLines(job: CompanionEventEnvelope) {
  const projection = projectCompanionJob(job)
  if (!isTerminalCompanionJob(job.status) || job.status === 'completed') return []
  const lines: string[] = []
  if (job.status === 'unknown_effect' || projection.effectOutcome === 'unknown_effect') lines.push(t('trace.jobs.unknownEffect'))
  if (projection.failureCategory) lines.push(t('trace.jobs.failureCategory', { value: projection.failureCategory }))
  if (projection.failedStep) lines.push(t('trace.jobs.failedStep', { value: projection.failedStep }))
  if (projection.completedSteps.length) lines.push(t('trace.jobs.completedSteps', { steps: projection.completedSteps.join(t('trace.listSeparator')) }))
  return lines
}

export function companionJobTagType(job: CompanionEventEnvelope): TagType {
  const status = projectCompanionJob(job).actionStatus
  if (status === 'verified') return 'success'
  if (status === 'completed') return 'info'
  if (status === 'failed' || status === 'unknown_effect') return 'danger'
  if (status === 'cancelled') return 'warning'
  return 'primary'
}

export function companionJobStatusLabel(job: CompanionEventEnvelope) {
  const status = projectCompanionJob(job).actionStatus
  const labels: Record<typeof status, string> = {
    executing: t('trace.jobStatus.executing'), completed: t('trace.jobStatus.completedUnverified'), verified: t('trace.jobStatus.verified'),
    failed: t('trace.status.failed'), unknown_effect: t('trace.jobStatus.unknownEffect'), cancelled: t('trace.status.cancelled'),
  }
  return labels[status]
}

export function companionJobEvidence(job: CompanionEventEnvelope) {
  return projectCompanionJob(job).evidence
}

export function companionToolName(job: CompanionEventEnvelope) {
  return projectCompanionJob(job).tool
}
