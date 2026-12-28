import { createHmac } from 'node:crypto'
import axios from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PythonService } from '../python'
import { OnboardingReadinessCoordinator } from '../onboarding-readiness-coordinator'
import { ONBOARDING_REQUIRED_TEXT_PROBES, type OnboardingProbeId, type OnboardingProbeResult, type OnboardingReadinessSnapshot } from '../../shared/onboarding-readiness'

vi.mock('axios', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }))
vi.mock('electron', () => ({ safeStorage: {} }))
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); vi.unstubAllEnvs() })
const identity = { service: 'yuizaki-python-backend', version: 'electron', instanceId: 'instance', generation: 3, startupNonce: 'nonce', pid: null }
const runtime = { service: identity.service, version: identity.version, instance_id: identity.instanceId, generation: identity.generation, startup_nonce: identity.startupNonce }

describe('fresh Python ping evidence without weakening identity', () => {
  it('rejects a reachable unrelated managed runtime and clears the error only after a valid probe', async () => {
    vi.stubEnv('DESKTOP_PET_SKIP_INTERNAL_PYTHON', '0')
    const service = new PythonService()
    vi.mocked(axios.get).mockResolvedValueOnce({ data: { ok: true, runtime: { ...runtime, generation: 2 } } })
    expect(await service.health(identity)).toBe(false)
    expect(service.getHealthProbe()?.error).toContain('identity does not match')
    vi.mocked(axios.get).mockResolvedValueOnce({ data: { ok: true, runtime } })
    expect(await service.health(identity)).toBe(true)
    expect(service.getHealthProbe()).toMatchObject({ error: null, source: 'python:/api/ping', budgetMs: 2000, checkedAt: expect.any(String), durationMs: expect.any(Number) })
  })

  it('retains the actual transport error for this probe', async () => {
    vi.stubEnv('DESKTOP_PET_SKIP_INTERNAL_PYTHON', '0')
    const service = new PythonService()
    vi.mocked(axios.get).mockRejectedValueOnce(new Error('timeout of 2000ms exceeded'))
    expect(await service.health(identity)).toBe(false)
    expect(service.getHealthProbe()?.error).toBe('timeout of 2000ms exceeded')
    expect(axios.get).toHaveBeenCalledWith(expect.stringContaining('/api/ping'), { timeout: 2000 })
  })

  it('requires a valid challenge proof from the external runtime', async () => {
    vi.stubEnv('DESKTOP_PET_SKIP_INTERNAL_PYTHON', '1')
    const token = 'test-backend-token'
    const service = new PythonService(token)
    vi.mocked(axios.get).mockResolvedValueOnce({ data: { ok: true, runtime, runtime_proof: 'a'.repeat(64) } })
    expect(await service.health()).toBe(false)
    expect(service.getHealthProbe()?.error).toContain('challenge proof is invalid')
    vi.mocked(axios.get).mockImplementationOnce(async url => ({ data: { ok: true, runtime, runtime_proof: createHmac('sha256', token)
      .update(`yuizaki-backend-proof-v1:${new URL(url).searchParams.get('challenge')}`).digest('hex') } }))
    expect(await service.health()).toBe(true)
  })
})

const setupCoordinator = (health: () => Promise<boolean>, fetchImpl: typeof fetch, start?: () => Promise<void>) => {
  let snapshot: OnboardingReadinessSnapshot = {
    schemaVersion: 1, runId: '', revision: 0, state: 'idle', operation: 'idle', readyForText: false,
    startedAt: null, completedAt: null, probes: [],
  }
  const store = {
    get: () => structuredClone(snapshot),
    set: (next: OnboardingReadinessSnapshot) => { snapshot = structuredClone(next); return structuredClone(next) },
  }
  return new OnboardingReadinessCoordinator(store as never, { health, start } as never,
    'http://127.0.0.1:1', 'test-backend-token', { avatar: async () => ({ visible: true, fallback: false }) },
    {} as never, fetchImpl, 50)
}

const checkedAt = '2026-11-01T12:00:00Z'
const readyProbe = (id: OnboardingProbeId, time = checkedAt) => ({
  id, status: 'ready', evidence: { checkedAt: time },
})
const runStartedAt = '2026-11-01T13:00:00Z'
const runCheckedAt = '2026-11-01T13:00:01Z'
type PythonProbe = ReturnType<typeof readyProbe> & {
  status: OnboardingProbeResult['status']
  dependencies?: OnboardingProbeId[]
}
const pythonScan = (probes: PythonProbe[], state = 'ready') => Response.json({
  schemaVersion: 1, runId: 'python-run', revision: 1, state, startedAt: runStartedAt, probes,
})

describe('bounded onboarding cleanup', () => {
  it('does not contact a model provider on a runtime-only start', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const coordinator = setupCoordinator(async () => true, fetchImpl, async () => undefined)
    const snapshot = await coordinator.startBackend({ checkTextReadiness: false })
    expect(snapshot.probes.find(probe => probe.id === 'backend.service')?.status).toBe('ready')
    expect(await coordinator.cancelBackend()).toEqual(snapshot)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('only scans text readiness after starting the backend', async () => {
    const coordinator = setupCoordinator(async () => true, vi.fn<typeof fetch>(), async () => undefined)
    const scan = vi.spyOn(coordinator, 'runProbe').mockImplementation(async () => coordinator.snapshot())
    await coordinator.startBackend()
    expect(scan).toHaveBeenCalledExactlyOnceWith({ probeIds: [...ONBOARDING_REQUIRED_TEXT_PROBES] })
  })

  it('rejects competing starts, scans and retries without replacing the active scan', async () => {
    vi.useFakeTimers()
    let finish!: (response: Response) => void
    const fetchImpl = vi.fn<typeof fetch>(() => new Promise(resolve => { finish = resolve }))
    const start = vi.fn(async () => undefined)
    const coordinator = setupCoordinator(async () => true, fetchImpl, start)
    const pending = coordinator.runProbe({ probeIds: ['tts.status'] })
    await vi.advanceTimersByTimeAsync(0)
    const active = coordinator.snapshot()
    const signal = fetchImpl.mock.calls[0]?.[1]?.signal

    await expect(coordinator.startBackend({ checkTextReadiness: false })).rejects.toThrow('already in progress')
    await expect(coordinator.runProbe({})).rejects.toThrow('already in progress')
    await expect(coordinator.retry({ runId: active.runId })).rejects.toThrow('already in progress')
    await expect(coordinator.cancelBackend()).resolves.toEqual(active)
    await expect(coordinator.cancelRun({ runId: 'stale' })).rejects.toThrow('Stale onboarding runId')
    expect(coordinator.snapshot()).toEqual(active)
    expect(start).not.toHaveBeenCalled()
    expect(signal?.aborted).toBe(false)

    finish(pythonScan([readyProbe('tts.status')]))
    expect((await pending).probes).toContainEqual(expect.objectContaining({ id: 'tts.status', status: 'ready' }))
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('keeps scan history timestamps during runtime-only start and blocks competing scans', async () => {
    let finish!: () => void
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(pythonScan([readyProbe('tts.status')]))
    const coordinator = setupCoordinator(async () => true, fetchImpl, () => new Promise<void>(resolve => { finish = resolve }))
    const history = await coordinator.runProbe({ probeIds: ['tts.status'] })
    const pending = coordinator.startBackend({ checkTextReadiness: false })
    await expect(coordinator.runProbe({})).rejects.toThrow('already in progress')
    expect(coordinator.snapshot()).toMatchObject({ operation: 'backend_start', completedAt: history.completedAt })
    finish()
    expect(await pending).toMatchObject({
      operation: 'idle', readyForText: false, runId: history.runId, completedAt: history.completedAt,
      probes: expect.arrayContaining(history.probes),
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('preserves unrelated probe history and a device report during a partial check', async () => {
    vi.useFakeTimers()
    const textProbes = ONBOARDING_REQUIRED_TEXT_PROBES.map(id => readyProbe(id))
    let finish!: (response: Response) => void
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(pythonScan(textProbes))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const coordinator = setupCoordinator(async () => true, fetchImpl)
    const text = await coordinator.runProbe({ probeIds: [...ONBOARDING_REQUIRED_TEXT_PROBES] })
    const pending = coordinator.runProbe({ probeIds: ['tts.status'] })
    await vi.advanceTimersByTimeAsync(0)
    const report = coordinator.reportDeviceProbe({ probeId: 'host.speaker', outcome: 'ready', messageCode: 'test_completed' })
    finish(pythonScan([...textProbes, readyProbe('tts.status')]))
    expect(await pending).toMatchObject({
      readyForText: true,
      probes: expect.arrayContaining([...report.probes, expect.objectContaining({ id: 'tts.status', status: 'ready' })]),
    })
    expect(text.readyForText).toBe(true)
  })

  it('merges transitive dependency results from a targeted Python scan', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(pythonScan([
      readyProbe('backend.service', runCheckedAt),
      { ...readyProbe('database.status', runCheckedAt), dependencies: ['backend.service'] },
      { ...readyProbe('memory.status', runCheckedAt), dependencies: ['database.status'] },
      readyProbe('llm.provider', runCheckedAt),
      readyProbe('mcp.snapshot'),
    ]))
    const coordinator = setupCoordinator(async () => true, fetchImpl)
    const snapshot = await coordinator.runProbe({ probeIds: ['memory.status'] })
    expect(snapshot.probes.map(probe => probe.id)).toEqual(['backend.service', 'database.status', 'memory.status'])
    expect(snapshot.readyForText).toBe(false)
    expect(JSON.parse(fetchImpl.mock.calls[0]![1]!.body as string)).toEqual({ probeIds: ['memory.status'] })
  })

  it('recomputes text readiness from fresh voice dependencies and ignores an older dependency result', async () => {
    const textProbes = ONBOARDING_REQUIRED_TEXT_PROBES.map(id => readyProbe(id))
    const voiceProbes: PythonProbe[] = [
      { ...readyProbe('asr.runtime', runCheckedAt), dependencies: ['backend.service'] },
      { ...readyProbe('tts.status', runCheckedAt), dependencies: ['backend.service'] },
    ]
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(pythonScan(textProbes))
      .mockResolvedValueOnce(pythonScan([
        { ...readyProbe('backend.service', runCheckedAt), status: 'unavailable' },
        ...voiceProbes.map(probe => ({ ...probe, status: 'degraded' as const })),
      ], 'blocked'))
      .mockResolvedValueOnce(pythonScan([readyProbe('backend.service'), ...voiceProbes]))
      .mockResolvedValueOnce(pythonScan([readyProbe('backend.service', runCheckedAt), ...voiceProbes]))
    const coordinator = setupCoordinator(async () => true, fetchImpl)
    const text = await coordinator.runProbe({ probeIds: [...ONBOARDING_REQUIRED_TEXT_PROBES] })
    const checkVoice = () => coordinator.runProbe({ probeIds: ['asr.runtime', 'tts.status'] })
    const failed = await checkVoice()
    const failedBackend = failed.probes.find(probe => probe.id === 'backend.service')
    expect(failed).toMatchObject({ state: 'blocked', readyForText: false })
    expect(failedBackend).toMatchObject({ status: 'unavailable', evidence: { checkedAt: runCheckedAt } })
    expect(failed.probes.filter(probe => probe.id.startsWith('llm.')))
      .toEqual(text.probes.filter(probe => probe.id.startsWith('llm.')))
    const stale = await checkVoice()
    expect(stale.readyForText).toBe(false)
    expect(stale.probes.find(probe => probe.id === 'backend.service')).toEqual(failedBackend)
    expect(await checkVoice()).toMatchObject({ state: 'ready', readyForText: true })

    fetchImpl.mockResolvedValueOnce(pythonScan(textProbes, 'cancelled'))
      .mockResolvedValueOnce(pythonScan([readyProbe('backend.service', runCheckedAt), ...voiceProbes]))
    const cancelled = await coordinator.runProbe({ probeIds: [...ONBOARDING_REQUIRED_TEXT_PROBES] })
    expect(cancelled).toMatchObject({ state: 'cancelled', readyForText: false })
    expect(await checkVoice()).toMatchObject({ state: 'blocked', readyForText: false })
  })

  it('keeps earlier results as history on explicit cancellation', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(pythonScan([readyProbe('tts.status')]))
      .mockResolvedValueOnce(pythonScan([], 'running'))
      .mockResolvedValueOnce(Response.json({}))
    const coordinator = setupCoordinator(async () => true, fetchImpl)
    const history = await coordinator.runProbe({ probeIds: ['tts.status'] })
    const pending = coordinator.runProbe({ probeIds: ['tts.status'] })
    await vi.advanceTimersByTimeAsync(0)
    const cancelled = await coordinator.cancelRun({ runId: coordinator.snapshot().runId })
    expect(cancelled).toMatchObject({ state: 'cancelled', operation: 'idle', probes: history.probes })
    expect(await pending).toEqual(cancelled)
    expect(fetchImpl).toHaveBeenLastCalledWith(expect.stringContaining('/cancel'), expect.objectContaining({
      body: JSON.stringify({ runId: 'python-run' }),
    }))
  })

  it('does not replace a user device result when running a full scan', async () => {
    const coordinator = setupCoordinator(async () => false, vi.fn<typeof fetch>())
    coordinator.reportDeviceProbe({ probeId: 'host.microphone', outcome: 'ready', messageCode: 'permission_granted' })
    const snapshot = await coordinator.runProbe({})
    expect(snapshot.probes.find(probe => probe.id === 'host.microphone')).toMatchObject({
      status: 'ready', evidence: { source: 'user_gesture' },
    })
  })

  it('does not probe Python for an exclusively host avatar scan', async () => {
    const health = vi.fn(async () => true)
    const fetchImpl = vi.fn<typeof fetch>()
    const coordinator = setupCoordinator(health, fetchImpl)
    const snapshot = await coordinator.runProbe({ probeIds: ['host.avatar'] })
    expect(snapshot.probes.find(probe => probe.id === 'host.avatar')?.status).toBe('ready')
    expect(health).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each(['health', 'cancel-fetch'])('bounds cleanup even when %s never settles', async stuck => {
    vi.useFakeTimers()
    const health = vi.fn(() => stuck === 'health' ? new Promise<boolean>(() => undefined) : Promise.resolve(true))
    const fetchImpl = vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined))
    const coordinator = setupCoordinator(health, fetchImpl)
    const cleanup = coordinator as unknown as { cancelPythonRun(runId: string): Promise<void> }
    let settled = false
    const operation = cleanup.cancelPythonRun('python-run').then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(60)
    expect(settled).toBe(true)
    if (stuck === 'cancel-fetch') {
      expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining('/cancel'), expect.objectContaining({ signal: expect.any(AbortSignal) }))
    }
    await operation
  })
})
