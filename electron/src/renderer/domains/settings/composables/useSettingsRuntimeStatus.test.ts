import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import type { LlmRuntimeStatusResponse, RuntimeReloadStatusResponse, TtsRuntimeStatusResponse } from '@/api/clients/settings-client'
import { useDomainRequest } from '@/shared/composables/useDomainRequest'
import { useSettingsRuntimeStatus } from './useSettingsRuntimeStatus'

let scope: EffectScope
const pending = (): RuntimeReloadStatusResponse => ({ sections: {
  llm: { state: 'pending', target_revision: 2, applied_revision: 1 },
} })
const setup = () => {
  const deps = {
    runtimeReload: ref<RuntimeReloadStatusResponse | null>(null),
    runtimeStatusRequest: useDomainRequest<RuntimeReloadStatusResponse>(),
    runtimeRetryRequest: useDomainRequest<RuntimeReloadStatusResponse>(),
    loadRuntimeStatus: vi.fn(async (): Promise<RuntimeReloadStatusResponse | null> => null),
    retryRuntime: vi.fn(async (_targets: Record<string, number>) => pending()),
    llmStatus: ref<LlmRuntimeStatusResponse | null>({ available: true }),
    llmStatusRequest: useDomainRequest<LlmRuntimeStatusResponse>(),
    loadLlmStatus: vi.fn(async () => null),
    ttsStatus: ref<TtsRuntimeStatusResponse | null>({ available: true }),
    ttsStatusRequest: useDomainRequest<TtsRuntimeStatusResponse>(),
    loadTtsStatus: vi.fn(async () => null),
    lastApplied: ref<string[]>([]),
    lastRuntimePending: ref<string[]>([]),
    isActive: vi.fn(() => true),
    isUnmounted: vi.fn(() => false),
    isSectionVisible: vi.fn((section: 'llm' | 'voice') => section === 'llm'),
  }
  return { ...deps, ...scope.run(() => useSettingsRuntimeStatus(deps))! }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { hidden: false })
  scope = effectScope()
})
afterEach(() => {
  scope.stop()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('settings runtime display and polling', () => {
  it('resets stale readiness and probes each visible applied revision once', async () => {
    const state = setup()
    const reset = vi.spyOn(state.llmStatusRequest, 'reset')
    state.runtimeReload.value = { sections: {
      llm: { state: 'applied', target_revision: 2, applied_revision: 2 },
      tts: { state: 'applied', target_revision: 3, applied_revision: 3 },
      svc: { state: 'unavailable', target_revision: 4, applied_revision: null },
    } }
    await nextTick()
    state.syncRuntimeReloadDisplay()
    expect(state.llmStatus.value).toBeNull()
    expect(state.ttsStatus.value).toBeNull()
    expect(reset).toHaveBeenCalledOnce()
    expect(state.loadLlmStatus).toHaveBeenCalledOnce()
    expect(state.loadTtsStatus).not.toHaveBeenCalled()
    expect(state.lastApplied.value).toEqual(['llm', 'tts'])
    expect(state.runtimeFailedSections.value).toEqual(['svc'])
    state.isSectionVisible.mockImplementation(section => section === 'voice')
    state.syncRuntimeReloadDisplay()
    state.syncRuntimeReloadDisplay()
    expect(state.loadTtsStatus).toHaveBeenCalledOnce()
    state.runtimeReload.value = pending()
    await nextTick()
    expect(reset).toHaveBeenCalledOnce()
    expect(state.lastApplied.value).toEqual([])
    expect(state.lastRuntimePending.value).toEqual(['llm'])
    state.runtimeReload.value = { sections: {
      llm: { state: 'applied', target_revision: 3, applied_revision: 2 },
    } }
    await nextTick()
    expect(reset).toHaveBeenCalledTimes(2)
    expect(state.lastApplied.value).toEqual([])
  })

  it('deduplicates one-second polls and supports explicit cancellation', async () => {
    const state = setup()
    state.runtimeReload.value = pending()
    await nextTick()
    state.scheduleRuntimeStatusPoll()
    state.scheduleRuntimeStatusPoll()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(state.loadRuntimeStatus).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(state.loadRuntimeStatus).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(1)
    state.stopRuntimeStatusPoll()
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.loadRuntimeStatus).toHaveBeenCalledOnce()
  })

  it.each(['inactive', 'unmounted', 'hidden', 'error'] as const)('stops scheduled polls when %s', async reason => {
    const state = setup()
    state.runtimeReload.value = pending()
    await nextTick()
    if (reason === 'inactive') state.isActive.mockReturnValue(false)
    if (reason === 'unmounted') state.isUnmounted.mockReturnValue(true)
    if (reason === 'hidden') Object.defineProperty(document, 'hidden', { value: true })
    if (reason === 'error') vi.spyOn(state.runtimeStatusRequest, 'error', 'get').mockReturnValue('offline')
    state.scheduleRuntimeStatusPoll()
    expect(vi.getTimerCount()).toBe(0)
    if (reason !== 'error') {
      await state.refreshRuntimeApplication()
      expect(state.loadRuntimeStatus).not.toHaveBeenCalled()
    }
  })

  it.each(['runtimeStatusRequest', 'runtimeRetryRequest'] as const)('skips refresh while %s is loading', async key => {
    const state = setup()
    vi.spyOn(state[key], 'loading', 'get').mockReturnValue(true)
    await state.refreshRuntimeApplication()
    expect(state.loadRuntimeStatus).not.toHaveBeenCalled()
  })

  it('ignores refresh completion after unmount', async () => {
    const state = setup()
    let resolve!: () => void
    state.loadRuntimeStatus.mockImplementation(() => new Promise<null>(done => { resolve = () => done(null) }))
    state.lastRuntimePending.value = ['llm']
    const refreshing = state.refreshRuntimeApplication()
    state.isUnmounted.mockReturnValue(true)
    resolve()
    await refreshing
    expect(state.lastRuntimePending.value).toEqual(['llm'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('copies retry targets and resynchronizes successful retries', async () => {
    const state = setup()
    state.runtimeReload.value = pending()
    await nextTick()
    state.stopRuntimeStatusPoll()
    const targets = { llm: 2 }
    await state.retryRuntimeApplication(targets)
    expect(state.retryRuntime).toHaveBeenCalledWith(targets)
    expect(state.retryRuntime.mock.calls[0][0]).not.toBe(targets)
    expect(state.lastRuntimePending.value).toEqual(['llm'])
    expect(vi.getTimerCount()).toBe(1)
    state.isUnmounted.mockReturnValue(true)
    state.stopRuntimeStatusPoll()
    await state.retryRuntimeApplication(targets)
    expect(vi.getTimerCount()).toBe(0)
  })
})
