import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCompanionPollScheduler } from './companion-runtime-poll-scheduler'

describe('companion runtime poll scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('starts one interval and forwards each poll result', async () => {
    const poll = vi.fn(async () => 'delivered' as const)
    const onResult = vi.fn()
    const scheduler = createCompanionPollScheduler({
      getIntervalMs: () => 1_000,
      isActive: () => true,
      poll,
      onResult,
    })

    scheduler.start()
    scheduler.start()
    await vi.advanceTimersByTimeAsync(2_000)

    expect(poll).toHaveBeenCalledTimes(2)
    expect(onResult).toHaveBeenCalledTimes(2)
    scheduler.stop()
  })

  it('does not schedule while inactive and stops polling when disabled', async () => {
    let active = false
    const abort = vi.fn()
    const poll = vi.fn(async () => 'empty' as const)
    const scheduler = createCompanionPollScheduler({
      getIntervalMs: () => 1_000,
      isActive: () => active,
      poll,
      onDisable: abort,
    })

    scheduler.start()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(poll).not.toHaveBeenCalled()

    active = true
    scheduler.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(poll).toHaveBeenCalledOnce()

    scheduler.setEnabled(false)
    expect(abort).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(poll).toHaveBeenCalledOnce()
  })
})
