import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { memoryClient } from '@/api/clients/memory-client'
import type { MemoryIndexRebuildJob, MemoryIndexStatus } from '@/api/clients/memory-client'
import { t } from '@/i18n'
import { describeFailure } from '@/shared/errors/describe-error'
import { getMemoryIndexUiStatus } from '../memory-index-status'

const rebuildTerminalStates = new Set<MemoryIndexRebuildJob['state']>(['cancelled', 'failed', 'interrupted', 'completed'])

interface MemoryIndexOptions {
  canReadMemory: () => boolean
  isDisposed: () => boolean
  getDocCount: () => number
  isLoadingDocs: () => boolean
  refreshMemoryState: () => Promise<void>
}

export function useMemoryIndex({
  canReadMemory,
  isDisposed,
  getDocCount,
  isLoadingDocs,
  refreshMemoryState,
}: MemoryIndexOptions) {
  const indexStatus = ref<MemoryIndexStatus | null>(null)
  const rebuildIndexLoading = ref(false)
  let activeRebuildJobId = ''
  let rebuildMonitorSequence = 0
  const lastObservedRebuildJob = ref<MemoryIndexRebuildJob | null>(null)
  const rebuildMonitorError = ref('')
  const indexStatusRefreshing = ref(false)
  let indexStatusSequence = 0

  const displayedRebuildJob = computed(() => {
    const lastJob = lastObservedRebuildJob.value
    return indexStatus.value?.job ?? (lastJob && rebuildTerminalStates.has(lastJob.state) ? lastJob : null)
  })
  const indexUiStatus = computed(() => getMemoryIndexUiStatus(indexStatus.value, isLoadingDocs()))
  const indexStatusLabel = computed(() => indexUiStatus.value.label)
  const indexAvailabilityLabel = computed(() => indexUiStatus.value.availabilityLabel)
  const indexStatusTone = computed(() => indexUiStatus.value.tone)

  const invalidateIndexStatusRead = () => { indexStatusSequence += 1 }

  const refreshIndexStatus = async () => {
    if (!canReadMemory()) return
    const sequence = ++indexStatusSequence
    try {
      const result = await memoryClient.getIndexStatus()
      if (!canReadMemory() || sequence !== indexStatusSequence) return
      indexStatus.value = result
      const job = indexStatus.value.job
      if (job) {
        lastObservedRebuildJob.value = job
        rebuildMonitorError.value = ''
      } else if (lastObservedRebuildJob.value && !rebuildTerminalStates.has(lastObservedRebuildJob.value.state)) {
        rebuildMonitorError.value = t('memoryPanel.rebuildJobMissing')
        activeRebuildJobId = ''
        rebuildMonitorSequence += 1
        rebuildIndexLoading.value = false
      }
      if (job && !rebuildTerminalStates.has(job.state)) {
        rebuildIndexLoading.value = true
        if (activeRebuildJobId !== job.job_id) void monitorMemoryIndexRebuild(job.job_id, false)
      } else {
        stopRebuildMonitoring()
        rebuildIndexLoading.value = false
      }
    } catch (error) {
      if (!canReadMemory() || sequence !== indexStatusSequence) return
      const message = describeFailure(error, t('memoryPanel.indexStatusReadFailed'))
      indexStatus.value = {
        status: 'error',
        count: getDocCount(),
        backend: 'unavailable',
        healthy: false,
        message,
        metadata: { index_healthy: false, index_dirty: true, degraded: true },
      }
      throw error
    }
  }

  const checkMemoryIndexStatus = async () => {
    if (indexStatusRefreshing.value) return
    indexStatusRefreshing.value = true
    try { await refreshIndexStatus() }
    catch (error) { ElMessage.error(describeFailure(error, t('memoryPanel.indexStatusReadFailed'))) }
    finally { indexStatusRefreshing.value = false }
  }

  let rebuildPollTimer: ReturnType<typeof window.setTimeout> | null = null
  let finishRebuildWait: (() => void) | null = null
  const waitForRebuildPoll = () => new Promise<void>(resolve => {
    finishRebuildWait = resolve
    rebuildPollTimer = window.setTimeout(() => {
      rebuildPollTimer = null
      finishRebuildWait = null
      resolve()
    }, 500)
  })
  const stopRebuildMonitoring = () => {
    rebuildMonitorSequence += 1
    activeRebuildJobId = ''
    rebuildIndexLoading.value = false
    if (rebuildPollTimer !== null) window.clearTimeout(rebuildPollTimer)
    rebuildPollTimer = null
    finishRebuildWait?.()
    finishRebuildWait = null
  }

  const projectRebuildJob = (job: MemoryIndexRebuildJob, indexState: string) => {
    if (isDisposed()) return
    const previous = lastObservedRebuildJob.value
    if (previous?.job_id === job.job_id) {
      if (rebuildTerminalStates.has(previous.state) && !rebuildTerminalStates.has(job.state)) return
      if (Date.parse(previous.updated_at) > Date.parse(job.updated_at)) return
    }
    indexStatusSequence += 1
    lastObservedRebuildJob.value = job
    const current = indexStatus.value
    indexStatus.value = {
      status: indexState,
      count: current?.count ?? getDocCount(),
      backend: current?.backend,
      healthy: current?.healthy,
      message: current?.message,
      metadata: current?.metadata,
      job,
    }
  }

  const monitorMemoryIndexRebuild = async (jobId: string, announceCompletion: boolean) => {
    if (!canReadMemory() || activeRebuildJobId === jobId) return
    stopRebuildMonitoring()
    const monitorSequence = ++rebuildMonitorSequence
    activeRebuildJobId = jobId
    rebuildIndexLoading.value = true
    rebuildMonitorError.value = ''
    let polls = 0
    try {
      while (canReadMemory() && activeRebuildJobId === jobId && monitorSequence === rebuildMonitorSequence) {
        if (++polls > 240) throw new Error(t('memoryPanel.trackingStopped'))
        const response = await memoryClient.getIndexRebuildJob(jobId)
        if (!canReadMemory() || activeRebuildJobId !== jobId || monitorSequence !== rebuildMonitorSequence) return
        projectRebuildJob(response.job, response.index_status)
        const observed = lastObservedRebuildJob.value
        const job = observed?.job_id === jobId ? observed : response.job
        if (rebuildTerminalStates.has(job.state)) {
          if (job.state === 'completed') {
            const indexedCount = Number(job.result?.indexed_count ?? job.processed_count)
            if (announceCompletion) ElMessage.success(t('memoryPanel.indexRebuilt', { count: indexedCount }))
            await refreshMemoryState()
          } else if (job.state === 'cancelled') {
            if (announceCompletion) ElMessage.info(t('memoryPanel.indexRebuildCancelled'))
            await refreshIndexStatus()
          } else if (announceCompletion) {
            ElMessage.error(job.last_error || t('memoryPanel.indexRebuildFailedRetry'))
          }
          break
        }
        await waitForRebuildPoll()
      }
    } catch (error) {
      if (canReadMemory() && activeRebuildJobId === jobId && monitorSequence === rebuildMonitorSequence) {
        rebuildMonitorError.value = describeFailure(error, t('memoryPanel.indexRebuildProgressFailed'))
        // A backend restart can discard the in-memory job; refresh once so stale
        // progress is not left looking active and the authority status is visible.
        if (error instanceof Error && /404|not found/i.test(error.message)) {
          await refreshIndexStatus().catch(() => undefined)
        } else {
          ElMessage.error(describeFailure(error, t('memoryPanel.indexRebuildProgressFailed')))
        }
      }
    } finally {
      if (activeRebuildJobId === jobId && monitorSequence === rebuildMonitorSequence) {
        activeRebuildJobId = ''
        rebuildIndexLoading.value = false
      }
    }
  }

  const rebuildMemoryIndex = async () => {
    if (rebuildIndexLoading.value) return
    rebuildIndexLoading.value = true
    try {
      const previousJob = indexStatus.value?.job
      const response = previousJob?.recoverable && rebuildTerminalStates.has(previousJob.state)
        ? await memoryClient.retryIndexRebuild(previousJob.job_id)
        : await memoryClient.rebuildIndex()
      if (isDisposed()) return
      projectRebuildJob(response.job, response.index_status)
      await monitorMemoryIndexRebuild(response.job.job_id, true)
    } catch (error) {
      rebuildIndexLoading.value = false
      rebuildMonitorError.value = describeFailure(error, t('memoryPanel.indexRebuildFailed'))
      ElMessage.error(rebuildMonitorError.value)
    }
  }

  const cancelMemoryIndexRebuild = async () => {
    const job = indexStatus.value?.job
    if (!job || !['queued', 'running', 'cancelling'].includes(job.state)) return
    try {
      const response = await memoryClient.cancelIndexRebuild(job.job_id)
      if (isDisposed() || displayedRebuildJob.value?.job_id !== job.job_id) return
      projectRebuildJob(response.job, response.index_status)
      if (!activeRebuildJobId) {
        rebuildIndexLoading.value = true
        void monitorMemoryIndexRebuild(job.job_id, false)
      }
    } catch (error) {
      ElMessage.error(describeFailure(error, t('memoryPanel.indexRebuildCancelFailed')))
    }
  }

  return {
    indexStatus,
    indexStatusLabel,
    indexAvailabilityLabel,
    indexStatusTone,
    indexStatusRefreshing,
    displayedRebuildJob,
    rebuildMonitorError,
    rebuildIndexLoading,
    refreshIndexStatus,
    checkMemoryIndexStatus,
    invalidateIndexStatusRead,
    stopRebuildMonitoring,
    rebuildMemoryIndex,
    cancelMemoryIndexRebuild,
  }
}
