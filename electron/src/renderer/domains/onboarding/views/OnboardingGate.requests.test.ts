import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OnboardingReadinessSnapshot } from '../../../../shared/onboarding-readiness'
import { ONBOARDING_REQUIRED_TEXT_PROBES } from '../../../../shared/onboarding-readiness'
import { useReadinessCheck } from '../useReadinessCheck'
import { getOnboardingApi } from '../onboardingApi'
import { panelDeclarations } from '../../tools/tests/panel-script.mjs'

vi.mock('@/i18n', () => ({ t: (key: string) => key }))
const { requestJson } = vi.hoisted(() => ({ requestJson: vi.fn() }))
vi.mock('@/api/clients/http-client', () => ({ CONTROL_ORIGIN: 'http://localhost:38945', requestJson }))

const snapshot = (revision: number, operation: OnboardingReadinessSnapshot['operation'] = 'probe_scan'): OnboardingReadinessSnapshot => ({
  schemaVersion: 1, revision, operation, runId: 'run-a', state: operation === 'idle' ? 'ready' : 'running',
  readyForText: operation === 'idle', startedAt: null, completedAt: null, probes: [],
})
const fixture = () => {
  const api = {
    snapshot: vi.fn<() => Promise<OnboardingReadinessSnapshot>>(), startBackend: vi.fn(), cancelBackend: vi.fn(),
    cancelRun: vi.fn(), reportDeviceProbe: vi.fn(), runProbe: vi.fn(), retry: vi.fn(), runRepair: vi.fn(),
  }
  return { api, state: useReadinessCheck(api) }
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('readiness polling', () => {
  it('keeps the last snapshot and retries a transient read failure during a scan', async () => {
    vi.useFakeTimers()
    const { api, state } = fixture()
    api.snapshot.mockResolvedValueOnce(snapshot(4)).mockRejectedValueOnce(new Error('temporarily offline')).mockResolvedValue(snapshot(5, 'idle'))
    state.start()
    await vi.advanceTimersByTimeAsync(900)
    expect(state.loadError.value).toBe('temporarily offline')
    expect(state.snapshot.value?.revision).toBe(4)
    await vi.advanceTimersByTimeAsync(900)
    expect(state.snapshot.value?.revision).toBe(5)
    expect(state.loadError.value).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores an older operation response after a newer snapshot was accepted', async () => {
    vi.useFakeTimers()
    const { api, state } = fixture()
    api.snapshot.mockResolvedValueOnce(snapshot(8, 'idle')).mockResolvedValue(snapshot(7, 'idle'))
    state.start()
    await state.refresh()
    expect(state.snapshot.value?.revision).toBe(8)
  })

  it('does not publish or poll after a screen closes during a snapshot request', async () => {
    vi.useFakeTimers()
    const { api, state } = fixture()
    let resolve!: (value: OnboardingReadinessSnapshot) => void
    api.snapshot.mockReturnValueOnce(new Promise(done => { resolve = done }))
    state.start(true)
    state.stop()
    resolve(snapshot(8))
    await vi.advanceTimersByTimeAsync(900)
    expect(state.snapshot.value).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels an optimistic backend start before the first operation poll', async () => {
    vi.useFakeTimers()
    const { api, state } = fixture()
    api.snapshot.mockResolvedValue(snapshot(4, 'idle'))
    api.cancelBackend.mockResolvedValue({ ...snapshot(6, 'idle'), state: 'cancelled', readyForText: false })
    state.start()
    await vi.advanceTimersByTimeAsync(0)
    let resolve!: (value: OnboardingReadinessSnapshot) => void
    const starting = state.run('start', () => new Promise(done => { resolve = done }))
    expect(state.cancellable.value).toBe(true)
    await state.cancel()
    expect(api.snapshot).toHaveBeenCalledOnce()
    expect(api.cancelBackend).toHaveBeenCalledOnce()
    expect(api.cancelRun).not.toHaveBeenCalled()
    resolve(snapshot(5, 'backend_start'))
    await starting
    expect(state.snapshot.value?.state).toBe('cancelled')
    state.stop()
  })

  it('cancels the current run without letting its older response resurrect it', async () => {
    vi.useFakeTimers()
    const { api, state } = fixture()
    api.snapshot.mockResolvedValueOnce(snapshot(4, 'idle')).mockResolvedValue(snapshot(5))
    state.start()
    await vi.advanceTimersByTimeAsync(0)
    let resolve!: (value: OnboardingReadinessSnapshot) => void
    const running = state.run('scan', () => new Promise(done => { resolve = done }))
    await vi.advanceTimersByTimeAsync(900)
    expect(state.cancellable.value).toBe(true)
    api.cancelRun.mockResolvedValue({ ...snapshot(6, 'idle'), state: 'cancelled', readyForText: false })
    await state.cancel()
    expect(api.cancelRun).toHaveBeenCalledWith({ runId: 'run-a' })
    resolve(snapshot(5))
    await running
    expect(state.snapshot.value?.state).toBe('cancelled')
    state.stop()
  })
})

describe('browser onboarding requests', () => {
  it('keeps distinct deadlines for backend start, probes, and short repairs', async () => {
    vi.stubGlobal('window', {})
    requestJson.mockResolvedValue(snapshot(5, 'idle'))
    const api = getOnboardingApi()
    await api.startBackend()
    await api.runProbe()
    await api.runRepair({ actionId: 'backend.retry' })
    await api.runRepair({ actionId: 'probe.retry:host.avatar' })
    await api.runRepair({ actionId: 'avatar.reload' })
    expect(requestJson.mock.calls.map(([url, options]) => [url.split('/api/onboarding/')[1], options.body, options.timeoutMs])).toEqual([
      ['backend/start', '{}', 180_000],
      ['run', '{}', 35_000],
      ['repair', '{"actionId":"backend.retry"}', 180_000],
      ['repair', '{"actionId":"probe.retry:host.avatar"}', 35_000],
      ['repair', '{"actionId":"avatar.reload"}', undefined],
    ])
  })
})

it('keeps first-run manual backend start separate from the text check', async () => {
  const source = panelDeclarations(new URL('./OnboardingGate.vue', import.meta.url), ['startBackend', 'checkText'])
  const { api } = fixture()
  const run = vi.fn(async (_action: string, execute: () => Promise<unknown>) => execute())
  const actions = new Function('api', 'run', 'ONBOARDING_REQUIRED_TEXT_PROBES',
    `${source}; return { startBackend, checkText }`)(api, run, ONBOARDING_REQUIRED_TEXT_PROBES)
  await actions.startBackend()
  expect(api.startBackend).toHaveBeenCalledExactlyOnceWith({ checkTextReadiness: false })
  expect(api.runProbe).not.toHaveBeenCalled()
  await actions.checkText()
  expect(api.runProbe).toHaveBeenCalledExactlyOnceWith({ probeIds: [...ONBOARDING_REQUIRED_TEXT_PROBES] })
})

describe('first-run model save', () => {
  const source = panelDeclarations(new URL('../components/OnboardingModelSetup.vue', import.meta.url), ['saveAndTest'])

  it('preserves an existing key and waits for the saved revision before requesting readiness', async () => {
    vi.useFakeTimers()
    const revision = (state: string, applied: number | null) => ({
      sections: { llm: { state, target_revision: 2, applied_revision: applied } },
    })
    const emit = vi.fn()
    const client = {
      save: vi.fn().mockResolvedValue({ runtime_reload: revision('pending', 1) }),
      runtimeStatus: vi.fn().mockResolvedValue(revision('applied', 2)),
    }
    const holder = <T,>(value: T) => ({ value })
    const draft = holder({ provider: 'custom', baseUrl: 'http://localhost/v1', apiKey: ' ', model: 'test' })
    const save = new Function('props', 'canSubmit', 'busy', 'error', 'errorDetail', 'draft', 'settingsClient', 'emit',
      `${source}; return saveAndTest`)({ checking: false }, holder(true), holder(false), holder(''), holder(''), draft, client, emit)
    const request = save()
    expect(client.save).toHaveBeenCalledExactlyOnceWith({ llm: { provider: 'custom', base_url: 'http://localhost/v1', model: 'test' } })
    expect(emit).not.toHaveBeenCalledWith('saved')
    await vi.advanceTimersByTimeAsync(350)
    await request
    expect(emit.mock.calls).toEqual([['saving', true], ['saved'], ['saving', false]])
  })
})
