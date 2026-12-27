import type { t as translate } from '@/i18n'
import { computed, ref } from 'vue'
import { memoryClient, type MemoryIndexRebuildJob, type MemoryIndexStatus } from '@/api/clients/memory-client'
import { useDomainRequest } from '@/shared/composables/useDomainRequest'
import { describeFailure } from '@/shared/errors/describe-error'

interface MemoryIndexRebuildDependencies {
  isUnmounted: () => boolean
  isMemorySectionVisible: () => boolean
  getBackend: () => string
  flushPendingSave: () => Promise<boolean>
  translate: typeof translate
  notifySuccess: (message: string) => void
  notifyWarning: (message: string) => void
}

export const useMemoryIndexRebuild = (deps: MemoryIndexRebuildDependencies) => {
  const memoryIndexStatus = ref<MemoryIndexStatus | null>(null)
  const memoryIndexStatusLoading = ref(false)
  const memoryIndexStatusError = ref('')
  const memoryRebuildJob = ref<MemoryIndexRebuildJob | null>(null)
  const memoryRebuildError = ref('')
  const memoryRebuildStarting = ref(false)
  const memoryRebuildCancelling = ref(false)
  const memoryRebuildRefreshing = ref(false)
  const rebuildRequest = useDomainRequest<Awaited<ReturnType<typeof memoryClient.rebuildIndex>>>()
  const memoryIndexWorking = computed(() => memoryRebuildStarting.value || Boolean(
    memoryRebuildJob.value && ['queued', 'running', 'cancelling'].includes(memoryRebuildJob.value.state),
  ))
  let statusSequence = 0
  let pollTimer: ReturnType<typeof window.setTimeout> | null = null
  let pollStartedAt = 0
  const t = deps.translate

  const stopMemoryRebuildPolling = () => {
    if (pollTimer !== null) window.clearTimeout(pollTimer)
    pollTimer = null
  }

  const applyMemoryRebuildJob = (job: MemoryIndexRebuildJob, notifyCompletion = true) => {
    const previous = memoryRebuildJob.value
    memoryRebuildJob.value = job
    memoryRebuildError.value = ''
    stopMemoryRebuildPolling()
    if (job.state === 'completed') {
      if (notifyCompletion && (previous?.job_id !== job.job_id || previous.state !== 'completed')) {
        deps.notifySuccess(t('settings.messages.memoryRebuildOk', {
          count: Number(job.result?.indexed_count ?? job.processed_count ?? 0),
          skipped: Number(job.result?.skipped_count ?? 0),
        }))
      }
    } else if (['failed', 'interrupted'].includes(job.state)) {
      memoryRebuildError.value = job.last_error || t('settings.messages.memoryRebuildFailed')
    } else if (job.state !== 'cancelled' && deps.isMemorySectionVisible()) {
      if (Date.now() - pollStartedAt >= 10 * 60 * 1000) {
        memoryRebuildError.value = t('settings.memory.rebuildPollStopped')
      } else {
        pollTimer = window.setTimeout(() => void refreshMemoryRebuild(), 1500)
      }
    }
  }

  const refreshMemoryIndexStatus = async () => {
    const sequence = ++statusSequence
    memoryIndexStatusLoading.value = true
    memoryIndexStatusError.value = ''
    try {
      const status = await memoryClient.getIndexStatus()
      if (deps.isUnmounted() || sequence !== statusSequence) return
      memoryIndexStatus.value = status
      if (status.job && !memoryRebuildJob.value) {
        pollStartedAt = Date.now()
        applyMemoryRebuildJob(status.job, false)
      }
    } catch (error) {
      if (!deps.isUnmounted() && sequence === statusSequence) {
        memoryIndexStatusError.value = describeFailure(error, t('settings.memory.statusFailed'))
      }
    } finally {
      if (sequence === statusSequence) memoryIndexStatusLoading.value = false
    }
  }

  const waitForMemoryBackend = async (expectedBackend: string) => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (deps.isUnmounted() || deps.getBackend() !== expectedBackend) return false
      const status = await memoryClient.getIndexStatus()
      if (deps.isUnmounted() || deps.getBackend() !== expectedBackend) return false
      memoryIndexStatus.value = status
      if (status.backend === expectedBackend) return true
      await new Promise<void>((resolve) => window.setTimeout(resolve, 100))
    }
    return false
  }

  const refreshMemoryRebuild = async () => {
    const jobId = memoryRebuildJob.value?.job_id
    if (!jobId || memoryRebuildRefreshing.value || memoryRebuildCancelling.value || deps.isUnmounted()) return
    stopMemoryRebuildPolling()
    memoryRebuildRefreshing.value = true
    try {
      const result = await memoryClient.getIndexRebuildJob(jobId)
      if (!deps.isUnmounted() && memoryRebuildJob.value?.job_id === jobId) applyMemoryRebuildJob(result.job)
    } catch (error) {
      if (!deps.isUnmounted()) memoryRebuildError.value = describeFailure(error, t('settings.messages.memoryRebuildFailed'))
    } finally {
      memoryRebuildRefreshing.value = false
    }
  }

  const cancelMemoryRebuild = async () => {
    const jobId = memoryRebuildJob.value?.job_id
    if (!jobId || !memoryIndexWorking.value || memoryRebuildRefreshing.value || memoryRebuildCancelling.value || deps.isUnmounted()) return
    stopMemoryRebuildPolling()
    memoryRebuildCancelling.value = true
    try {
      const result = await memoryClient.cancelIndexRebuild(jobId)
      if (!deps.isUnmounted() && memoryRebuildJob.value?.job_id === jobId) applyMemoryRebuildJob(result.job)
    } catch (error) {
      if (!deps.isUnmounted()) memoryRebuildError.value = describeFailure(error, t('settings.messages.memoryRebuildFailed'))
    } finally {
      memoryRebuildCancelling.value = false
    }
  }

  const handleRebuildMemoryIndex = async () => {
    if (memoryIndexWorking.value) return
    if (deps.getBackend() === 'inmemory') {
      deps.notifyWarning(t('settingsPanel.message.inMemoryNoIndex'))
      return
    }
    memoryRebuildStarting.value = true
    memoryRebuildError.value = ''
    try {
      if (!(await deps.flushPendingSave()) || deps.isUnmounted()) return
      const backend = deps.getBackend()
      if (!(await waitForMemoryBackend(backend))) {
        memoryRebuildError.value = t('settingsPanel.message.memoryBackendSwitching')
        return
      }
      const result = await rebuildRequest.execute(() => memoryClient.rebuildIndex())
      if (deps.isUnmounted()) return
      if (!result) {
        memoryRebuildError.value = rebuildRequest.error || t('settings.messages.memoryRebuildFailed')
        return
      }
      pollStartedAt = Date.now()
      applyMemoryRebuildJob(result.job)
    } catch (error) {
      if (!deps.isUnmounted()) memoryRebuildError.value = describeFailure(error, t('settings.messages.memoryRebuildFailed'))
    } finally {
      memoryRebuildStarting.value = false
    }
  }

  return {
    memoryIndexStatus,
    memoryIndexStatusLoading,
    memoryIndexStatusError,
    memoryRebuildJob,
    memoryRebuildError,
    memoryRebuildCancelling,
    memoryRebuildRefreshing,
    memoryIndexWorking,
    refreshMemoryIndexStatus,
    stopMemoryRebuildPolling,
    applyMemoryRebuildJob,
    refreshMemoryRebuild,
    cancelMemoryRebuild,
    handleRebuildMemoryIndex,
  }
}
