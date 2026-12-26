import type { ModelResourceStatusPayload, ResourceDownloadProgress } from '@/../shared/resource-manager'

type ResourceProgressPollingOptions = {
  intervalMs: number
  isVisible: () => boolean
  isUnmounted: () => boolean
  getStatusVersion: () => number
  hasResourceAction: () => boolean
  hasUncertainState: () => boolean
  hasCancellationPending: () => boolean
  activeDownloads: () => ResourceDownloadProgress[]
  progress: () => Promise<{ activeDownloads: ResourceDownloadProgress[] }>
  fetchStatus: () => Promise<ModelResourceStatusPayload>
  applyStatus: (status: ModelResourceStatusPayload) => void
  updateProgress: (downloads: ResourceDownloadProgress[]) => void
  onStopped: (message: string, error?: unknown) => void
  describeFailure: (error: unknown, fallback: string) => string
  stoppedMessage: string
  maxRuntimeMs?: number
  maxFailures?: number
}

export function useResourceProgressPolling(options: ResourceProgressPollingOptions) {
  let timer: ReturnType<typeof window.setInterval> | null = null
  let busy = false
  let failures = 0
  let startedAt = 0
  const maxRuntimeMs = options.maxRuntimeMs ?? 30 * 60 * 1000
  const maxFailures = options.maxFailures ?? 3

  const stop = () => {
    if (timer === null) return
    window.clearInterval(timer)
    timer = null
  }

  const poll = async () => {
    if (busy || !options.isVisible()) return
    if (Date.now() - startedAt >= maxRuntimeMs) {
      stop()
      options.onStopped(options.stoppedMessage)
      return
    }
    busy = true
    const version = options.getStatusVersion()
    try {
      const hadActiveDownloads = options.activeDownloads().length > 0
      const progress = await options.progress()
      if (!options.isVisible() || version !== options.getStatusVersion()) return
      if (
        (hadActiveDownloads || options.hasCancellationPending() || options.hasUncertainState())
        && progress.activeDownloads.length === 0
        && !options.hasResourceAction()
      ) {
        const status = await options.fetchStatus()
        if (options.isUnmounted() || version !== options.getStatusVersion()) return
        options.applyStatus(status)
      } else {
        options.updateProgress(progress.activeDownloads)
      }
      failures = 0
    } catch (error) {
      if (options.isUnmounted() || version !== options.getStatusVersion()) return
      failures += 1
      if (failures >= maxFailures) {
        stop()
        options.onStopped(options.describeFailure(error, options.stoppedMessage), error)
      }
    } finally {
      busy = false
      if (
        !options.hasResourceAction()
        && !options.hasUncertainState()
        && !options.hasCancellationPending()
        && options.activeDownloads().length === 0
      ) stop()
    }
  }

  const sync = () => {
    const shouldPoll = options.hasResourceAction()
      || options.activeDownloads().length > 0
      || options.hasUncertainState()
      || options.hasCancellationPending()
    if (!shouldPoll || !options.isVisible()) {
      stop()
      return
    }
    if (timer !== null) return
    failures = 0
    startedAt = Date.now()
    timer = window.setInterval(() => void poll(), options.intervalMs)
  }

  return { poll, stop, sync }
}
