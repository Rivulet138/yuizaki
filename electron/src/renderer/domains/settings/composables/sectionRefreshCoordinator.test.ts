import { describe, expect, it, vi } from 'vitest'
import { createSectionRefreshCoordinator } from './sectionRefreshCoordinator'

describe('section refresh coordinator', () => {
  it('skips unavailable sections and deduplicates overlapping requests per section', async () => {
    let ready = false
    let section: 'llm' | 'voice' = 'llm'
    let resolveLlm: (() => void) | undefined
    const refreshSection = vi.fn((value: 'llm' | 'voice') => value === 'llm'
      ? new Promise<void>((resolve) => { resolveLlm = resolve })
      : Promise.resolve())
    const refresh = createSectionRefreshCoordinator({
      getSection: () => section,
      isReady: () => ready,
      isVisible: () => true,
      refreshSection,
    })

    await refresh()
    expect(refreshSection).not.toHaveBeenCalled()
    ready = true
    const first = refresh()
    const second = refresh()
    expect(refreshSection).toHaveBeenCalledTimes(0)
    await Promise.resolve()
    expect(refreshSection).toHaveBeenCalledTimes(1)
    expect(first).toBe(second)
    resolveLlm?.()
    await Promise.all([first, second])

    section = 'voice'
    await refresh()
    expect(refreshSection).toHaveBeenCalledTimes(2)
  })

  it('skips hidden sections and reports errors without rejecting the refresh call', async () => {
    const onError = vi.fn()
    const error = new Error('unavailable')
    const refreshSection = vi.fn(() => { throw error })
    const refresh = createSectionRefreshCoordinator({
      getSection: () => 'llm' as const,
      isReady: () => true,
      isVisible: () => false,
      refreshSection,
      onError,
    })

    await expect(refresh()).resolves.toBeUndefined()
    expect(refreshSection).not.toHaveBeenCalled()

    const visibleRefresh = createSectionRefreshCoordinator({
      getSection: () => 'llm' as const,
      isReady: () => true,
      isVisible: () => true,
      refreshSection,
      onError,
    })
    await expect(visibleRefresh()).resolves.toBeUndefined()
    expect(onError).toHaveBeenCalledWith(error)
  })
})
