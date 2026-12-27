import type { t as translate } from '@/i18n'
import { computed, type Ref } from 'vue'
import { memoryClient, type MemoryIndexRebuildJob, type MemoryIndexStatus } from '@/api/clients/memory-client'
import { describeFailure } from '@/shared/errors/describe-error'

interface MemoryIndexRebuildState {
  indexStatus: Ref<MemoryIndexStatus | null>
  indexStatusLoading: Ref<boolean>
  indexStatusError: Ref<string>
  rebuildJob: Ref<MemoryIndexRebuildJob | null>
  rebuildError: Ref<string>
  rebuildStarting: Ref<boolean>
  rebuildCancelling: Ref<boolean>
  rebuildRefreshing: Ref<boolean>
}

interface MemoryIndexRebuildDependencies {
  state: MemoryIndexRebuildState
  isUnmounted: () => boolean
  isSectionVisible: (section: 'memory') => boolean
  getBackend: () => string
  flushPendingSave: () => Promise<boolean>
  executeRebuild: () => Promise<{ job: MemoryIndexRebuildJob } | null>
  getRebuildRequestError: () => string | null
  translate: typeof translate
  notifySuccess: (message: string) => void
  notifyWarning: (message: string) => void
  describeFailure: typeof describeFailure
}

export const useMemoryIndexRebuild = (deps: MemoryIndexRebuildDependencies) => {
  const state = deps.state
  const memoryIndexWorking = computed(() => state.rebuildStarting.value || Boolean(
    state.rebuildJob.value && ['queued', 'running', 'cancelling'].includes(state.rebuildJob.value.state),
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
    const previous = state.rebuildJob.value
    state.rebuildJob.value = job
    state.rebuildError.value = ''
    stopMemoryRebuildPolling()
    if (job.state === 'completed') {
      if (notifyCompletion && (previous?.job_id !== job.job_id || previous.state !== 'completed')) {
        deps.notifySuccess(t('settings.messages.memoryRebuildOk', {
          count: Number(job.result?.indexed_count ?? job.processed_count ?? 0),
          skipped: Number(job.result?.skipped_count ?? 0),
        }))
      }
    } else if (['failed', 'interrupted'].includes(job.state)) {
      state.rebuildError.value = job.last_error || t('settings.messages.memoryRebuildFailed')
    } else if (job.state !== 'cancelled' && deps.isSectionVisible('memory')) {
      if (Date.now() - pollStartedAt >= 10 * 60 * 1000) {
        state.rebuildError.value = t('settings.memory.rebuildPollStopped')
      } else {
        pollTimer = window.setTimeout(() => void refreshMemoryRebuild(), 1500)
      }
    }
  }

  const refreshMemoryIndexStatus = async () => {
    const sequence = ++statusSequence
    state.indexStatusLoading.value = true
    state.indexStatusError.value = ''
    try {
      const status = await memoryClient.getIndexStatus()
      if (deps.isUnmounted() || sequence !== statusSequence) return
      state.indexStatus.value = status
      if (status.job && !state.rebuildJob.value) {
        pollStartedAt = Date.now()
        applyMemoryRebuildJob(status.job, false)
      }
    } catch (error) {
      if (!deps.isUnmounted() && sequence === statusSequence) {
        state.indexStatusError.value = deps.describeFailure(error, t('settings.memory.statusFailed'))
      }
    } finally {
      if (sequence === statusSequence) state.indexStatusLoading.value = false
    }
  }

  const waitForMemoryBackend = async (expectedBackend: string) => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (deps.isUnmounted() || deps.getBackend() !== expectedBackend) return false
      const status = await memoryClient.getIndexStatus()
      if (deps.isUnmounted() || deps.getBackend() !== expectedBackend) return false
      state.indexStatus.value = status
      if (status.backend === expectedBackend) return true
      await new Promise<void>((resolve) => window.setTimeout(resolve, 100))
    }
    return false
  }

  const refreshMemoryRebuild = async () => {
    const jobId = state.rebuildJob.value?.job_id
    if (!jobId || state.rebuildRefreshing.value || state.rebuildCancelling.value || deps.isUnmounted()) return
    stopMemoryRebuildPolling()
    state.rebuildRefreshing.value = true
    try {
      const result = await memoryClient.getIndexRebuildJob(jobId)
      if (!deps.isUnmounted() && state.rebuildJob.value?.job_id === jobId) applyMemoryRebuildJob(result.job)
    } catch (error) {
      if (!deps.isUnmounted()) state.rebuildError.value = deps.describeFailure(error, t('settings.messages.memoryRebuildFailed'))
    } finally {
      state.rebuildRefreshing.value = false
    }
  }

  const cancelMemoryRebuild = async () => {
    const jobId = state.rebuildJob.value?.job_id
    if (!jobId || !memoryIndexWorking.value || state.rebuildRefreshing.value || state.rebuildCancelling.value || deps.isUnmounted()) return
    stopMemoryRebuildPolling()
    state.rebuildCancelling.value = true
    try {
      const result = await memoryClient.cancelIndexRebuild(jobId)
      if (!deps.isUnmounted() && state.rebuildJob.value?.job_id === jobId) applyMemoryRebuildJob(result.job)
    } catch (error) {
      if (!deps.isUnmounted()) state.rebuildError.value = deps.describeFailure(error, t('settings.messages.memoryRebuildFailed'))
    } finally {
      state.rebuildCancelling.value = false
    }
  }

  const handleRebuildMemoryIndex = async () => {
    if (memoryIndexWorking.value) return
    if (deps.getBackend() === 'inmemory') {
      deps.notifyWarning(t('settingsPanel.message.inMemoryNoIndex'))
      return
    }
    state.rebuildStarting.value = true
    state.rebuildError.value = ''
    try {
      if (!(await deps.flushPendingSave()) || deps.isUnmounted()) return
      const backend = deps.getBackend()
      if (!(await waitForMemoryBackend(backend))) {
        state.rebuildError.value = t('settingsPanel.message.memoryBackendSwitching')
        return
      }
      const result = await deps.executeRebuild()
      if (deps.isUnmounted()) return
      if (!result) {
        state.rebuildError.value = deps.getRebuildRequestError() || t('settings.messages.memoryRebuildFailed')
        return
      }
      pollStartedAt = Date.now()
      applyMemoryRebuildJob(result.job)
    } catch (error) {
      if (!deps.isUnmounted()) state.rebuildError.value = deps.describeFailure(error, t('settings.messages.memoryRebuildFailed'))
    } finally {
      state.rebuildStarting.value = false
    }
  }

  return {
    memoryIndexWorking,
    refreshMemoryIndexStatus,
    stopMemoryRebuildPolling,
    applyMemoryRebuildJob,
    refreshMemoryRebuild,
    cancelMemoryRebuild,
    handleRebuildMemoryIndex,
  }
}
