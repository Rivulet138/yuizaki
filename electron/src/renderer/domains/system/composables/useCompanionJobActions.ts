import { ElMessage, ElMessageBox } from 'element-plus'
import { systemClient } from '@/api/client'
import { t } from '@/i18n'
import { getSocketClient } from '@/net/socketClient'
import type { CompanionEventEnvelope } from '@/../shared/companion-event'
import {
  canConfirmUnknownEffectRetry, canRecheckCompanionJob, canResumeCompanionJob, canRetryCompanionJob,
  companionJobToolArgs, isToolCompanionJob, projectCompanionJob,
} from '@/app/runtime/companionJobProjection'
import { companionToolName } from '../agentTracePresentation'
import type { useSystemDomain } from './useSystemDomain'

type SystemDomain = ReturnType<typeof useSystemDomain>
type PendingSet = { value: Set<string> }

export function useCompanionJobActions(options: {
  domain: SystemDomain
  retryingIds: PendingSet
  recheckingIds: PendingSet
}) {
  const { domain, retryingIds, recheckingIds } = options
  const addPending = (setRef: PendingSet, key: string) => { setRef.value = new Set(setRef.value).add(key) }
  const removePending = (setRef: PendingSet, key: string) => {
    const next = new Set(setRef.value)
    next.delete(key)
    setRef.value = next
  }

  const resumeCompanionJob = async (job: CompanionEventEnvelope) => {
    if (!canResumeCompanionJob(job)) return
    const projection = projectCompanionJob(job)
    addPending(retryingIds, job.jobId)
    try {
      const result = await systemClient.resumeAgentRecovery({
        recovery_handle: projection.recoveryHandle,
        ...(job.workspaceId ? { workspace_id: job.workspaceId } : {}),
        session_id: job.sessionId,
        turn_id: job.turnId,
        failed_step_id: projection.failedStep,
      })
      if (result.ok === false) {
        ElMessage.error(t('trace.message.resumeHandleExpired'))
        return
      }
      await domain.loadCompanionRuntime()
      ElMessage.success(t('trace.message.resumed'))
    } catch (error) {
      const status = typeof error === 'object' && error !== null && 'status' in error
        ? Number((error as { status?: unknown }).status)
        : 0
      const backendCode = typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : ''
      if (status === 409 || backendCode === 'invalid_or_expired_recovery_handle') ElMessage.error(t('trace.message.resumeHandleExpired'))
      else ElMessage.error(t('trace.message.resumeFailed'))
    } finally {
      removePending(retryingIds, job.jobId)
    }
  }

  const retryCompanionJob = async (job: CompanionEventEnvelope, unknownEffectAcknowledged = false) => {
    if (!canRetryCompanionJob(job) && !(unknownEffectAcknowledged && canConfirmUnknownEffectRetry(job))) return
    addPending(retryingIds, job.jobId)
    try {
      if (isToolCompanionJob(job)) {
        const toolName = companionToolName(job)
        const args = companionJobToolArgs(job)
        if (!toolName || !args) return
        const retryRequestId = `${job.requestId}:retry:${Date.now()}`
        const socketClient = getSocketClient()
        if (!socketClient.isConnected()) {
          ElMessage.error(t('trace.message.realtimeDisconnected'))
          return
        }
        socketClient.sendToolCall(retryRequestId, toolName, args, {
          requestId: retryRequestId, runId: job.runId, jobId: job.jobId, source: 'desktop', retry: true,
        })
        ElMessage.success(t('trace.message.retrySent'))
        await new Promise(resolve => window.setTimeout(resolve, 80))
        await domain.loadCompanionRuntime()
        return
      }
      const taskId = String(job.data?.taskId || '').trim()
      if (!taskId) return
      const result = await domain.runScheduleNow(taskId)
      if (result?.ok) {
        ElMessage.success(t('trace.message.jobRequeued'))
        await Promise.all([domain.loadCompanionRuntime(), domain.loadSchedules()])
      }
    } finally {
      removePending(retryingIds, job.jobId)
    }
  }

  const recheckCompanionJob = async (job: CompanionEventEnvelope) => {
    if (!canRecheckCompanionJob(job)) return
    const toolName = companionToolName(job)
    const args = companionJobToolArgs(job)
    if (!toolName || !args) return
    addPending(recheckingIds, job.jobId)
    try {
      const recheckId = `${job.requestId}:recheck:${Date.now()}`
      const result = await getSocketClient().requestToolRecheck(recheckId, toolName, args, {
        requestId: job.requestId, runId: job.runId, jobId: job.jobId, source: 'desktop',
      })
      if (result.status === 'verified') ElMessage.success(t('trace.message.statusVerified'))
      else if (result.status === 'unverified') ElMessage.warning(t('trace.message.statusUnverified'))
      else if (result.status === 'unavailable') ElMessage.warning(t('trace.message.recheckUnavailable'))
      else ElMessage.error(t('trace.message.recheckFailed'))
      await domain.loadCompanionRuntime()
    } catch {
      ElMessage.error(t('trace.message.recheckTimeout'))
    } finally {
      removePending(recheckingIds, job.jobId)
    }
  }

  const confirmUnknownEffectRetry = async (job: CompanionEventEnvelope) => {
    if (!canConfirmUnknownEffectRetry(job)) return
    try {
      await ElMessageBox.confirm(t('trace.confirm.unknownEffectBody'), t('trace.confirm.unknownEffectTitle'), {
        confirmButtonText: t('trace.confirm.checkedRetry'), cancelButtonText: t('trace.confirm.cancel'), type: 'warning',
      })
    } catch {
      return
    }
    await retryCompanionJob(job, true)
  }

  return {
    resumeCompanionJob, retryCompanionJob, recheckCompanionJob, confirmUnknownEffectRetry,
    canResumeCompanionJob, canRetryCompanionJob, canConfirmUnknownEffectRetry, canRecheckCompanionJob,
  }
}
