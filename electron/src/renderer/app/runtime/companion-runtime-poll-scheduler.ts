export interface CompanionPollSchedulerOptions<TResult> {
  getIntervalMs: () => number
  isActive: () => boolean
  poll: () => Promise<TResult>
  onTick?: () => void
  onResult?: (result: TResult) => void
  onDisable?: () => void
}

export const createCompanionPollScheduler = <TResult>(options: CompanionPollSchedulerOptions<TResult>) => {
  let enabled = true
  let timer: ReturnType<typeof setInterval> | null = null

  const clearTimer = () => {
    if (timer !== null) clearInterval(timer)
    timer = null
  }

  const start = () => {
    if (!enabled || !options.isActive() || timer !== null) return
    timer = setInterval(() => {
      options.onTick?.()
      void options.poll().then((result) => options.onResult?.(result))
    }, options.getIntervalMs())
  }

  const setEnabled = (nextEnabled: boolean) => {
    if (enabled === nextEnabled) return
    enabled = nextEnabled
    if (!enabled) {
      options.onDisable?.()
      clearTimer()
      return
    }
    start()
  }

  const stop = () => {
    clearTimer()
  }

  return {
    start,
    stop,
    setEnabled,
    isEnabled: () => enabled,
  }
}
