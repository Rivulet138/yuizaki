import { beforeEach, describe, expect, it, vi } from 'vitest'
import { settingsClient, type LocalRuntimeDiscoveryResponse } from '@/api/clients/settings-client'
import { useSettingsLocalRuntime } from './useSettingsLocalRuntime'

vi.mock('@/api/clients/settings-client', () => ({ settingsClient: { discoverLocal: vi.fn() } }))

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const emptyDiscovery = (): LocalRuntimeDiscoveryResponse => ({ llm: [], asr: [], tts: [], svc: [], memory: [] })

const setup = () => {
  const form = {
    asr: { provider: 'existing', base_url: 'old-asr' },
    tts: { provider: 'openai-compatible' as 'openai-compatible' | 'genie-tts', genie_model_dir: 'old-models' },
    svc: { provider: 'existing', base_url: 'old-svc' },
    memory: { backend: 'local', qdrant_url: 'old-memory' },
  }
  const deps = {
    form,
    flushPendingSave: vi.fn(async () => true),
    isUnmounted: vi.fn(() => false),
    captureFormDraft: () => form,
    debouncedSave: vi.fn(),
    saveActiveTtsPatch: vi.fn(),
    translate: (key: string) => key,
    notify: { warning: vi.fn(), info: vi.fn(), success: vi.fn(), error: vi.fn() },
  }
  return { ...deps, ...useSettingsLocalRuntime(deps) }
}

beforeEach(() => vi.resetAllMocks())

describe('local runtime candidate application', () => {
  it.each([
    ['asr', 'applyLocalAsrDiscovery', { base_url: 'new-asr', provider: 'funasr-service' }, { provider: 'funasr-service', base_url: 'new-asr' }],
    ['svc', 'applyLocalSvcDiscovery', { base_url: 'new-svc' }, { provider: 'soulx-service', base_url: 'new-svc' }],
    ['memory', 'applyLocalMemoryDiscovery', { qdrant_url: 'new-memory' }, { backend: 'qdrant', qdrant_url: 'new-memory' }],
  ] as const)('applies the first ready %s candidate with a narrow save patch', async (service, action, candidate, patch) => {
    const state = setup()
    const result = emptyDiscovery()
    result[service] = [{ id: 'unready', ok: false }, { id: 'ready', ok: true, ...candidate }, { id: 'later', ok: true }]
    vi.mocked(settingsClient.discoverLocal).mockResolvedValue(result)
    await state[action]()
    expect(state.form[service]).toEqual(patch)
    expect(state.debouncedSave).toHaveBeenCalledExactlyOnceWith({ [service]: patch })
    expect(state.saveActiveTtsPatch).not.toHaveBeenCalled()
    expect(state.notify.info).toHaveBeenCalledWith('settings.messages.localDetectDraft')
  })

  it('keeps the ASR provider default when discovery supplies no provider', async () => {
    const state = setup()
    vi.mocked(settingsClient.discoverLocal).mockResolvedValue({ ...emptyDiscovery(), asr: [{ id: 'asr', ok: true, base_url: 'new-asr' }] })
    await state.applyLocalAsrDiscovery()
    expect(state.debouncedSave).toHaveBeenCalledWith({ asr: { provider: 'sherpa-onnx', base_url: 'new-asr' } })
  })

  it.each([true, false])('applies TTS through the active profile callback with model directory present=%s', async exists => {
    const state = setup()
    vi.mocked(settingsClient.discoverLocal).mockResolvedValue({
      ...emptyDiscovery(), tts: [{ id: 'tts', ok: true, installed: true, model_dir: 'new-models', model_dir_exists: exists }],
    })
    await state.applyLocalTtsDiscovery()
    expect(state.form.tts).toEqual({ provider: 'genie-tts', genie_model_dir: exists ? 'new-models' : 'old-models' })
    expect(state.saveActiveTtsPatch).toHaveBeenCalledExactlyOnceWith(exists
      ? { provider: 'genie-tts', genie_model_dir: 'new-models' }
      : { provider: 'genie-tts' })
    expect(state.debouncedSave).not.toHaveBeenCalled()
    expect(exists ? state.notify.info : state.notify.success).toHaveBeenCalledWith(exists
      ? 'settings.messages.localDetectDraft'
      : 'settings.messages.localTtsLibraryDetected')
  })

  it.each(['applyLocalAsrDiscovery', 'applyLocalTtsDiscovery', 'applyLocalSvcDiscovery', 'applyLocalMemoryDiscovery'] as const)(
    'warns without changing the form when %s finds no candidate', async action => {
      const state = setup()
      const before = JSON.stringify(state.form)
      vi.mocked(settingsClient.discoverLocal).mockResolvedValue(emptyDiscovery())
      await state[action]()
      expect(JSON.stringify(state.form)).toBe(before)
      expect(state.notify.warning).toHaveBeenCalledWith('settings.messages.localDetectNone')
      expect(state.debouncedSave).not.toHaveBeenCalled()
      expect(state.saveActiveTtsPatch).not.toHaveBeenCalled()
    },
  )
})

describe('local runtime discovery guards', () => {
  it('waits for flush and suppresses discovery if the panel unmounts while flushing', async () => {
    const state = setup()
    const flush = deferred<boolean>()
    state.flushPendingSave.mockReturnValueOnce(flush.promise)
    const action = state.applyLocalAsrDiscovery()
    expect(settingsClient.discoverLocal).not.toHaveBeenCalled()
    state.isUnmounted.mockReturnValue(true)
    flush.resolve(true)
    await action
    expect(settingsClient.discoverLocal).not.toHaveBeenCalled()
  })

  it('shares loading across service actions and ignores a result after unmount', async () => {
    const state = setup()
    const discovery = deferred<LocalRuntimeDiscoveryResponse>()
    vi.mocked(settingsClient.discoverLocal).mockReturnValueOnce(discovery.promise)
    const first = state.applyLocalAsrDiscovery()
    await Promise.resolve()
    expect(state.localDiscoveryRequest.loading).toBe(true)
    await state.applyLocalSvcDiscovery()
    expect(settingsClient.discoverLocal).toHaveBeenCalledOnce()
    state.isUnmounted.mockReturnValue(true)
    discovery.resolve({ ...emptyDiscovery(), asr: [{ id: 'asr', ok: true, base_url: 'new-asr' }] })
    await first
    expect(state.localDiscoveryRequest.loading).toBe(false)
    expect(state.form.asr.base_url).toBe('old-asr')
    expect(state.debouncedSave).not.toHaveBeenCalled()
    expect(state.notify.info).not.toHaveBeenCalled()
  })

  it('preserves failed request feedback and clears loading', async () => {
    const state = setup()
    const logging = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      vi.mocked(settingsClient.discoverLocal).mockRejectedValueOnce(new Error('discovery failed'))
      await state.applyLocalAsrDiscovery()
      expect(state.localDiscoveryRequest.error).toContain('discovery failed')
      expect(state.localDiscoveryRequest.loading).toBe(false)
      expect(state.notify.error).toHaveBeenCalledWith(state.localDiscoveryRequest.error)
      expect(state.debouncedSave).not.toHaveBeenCalled()
    } finally { logging.mockRestore() }
  })
})
