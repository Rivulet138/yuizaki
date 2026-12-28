import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OnboardingReadinessSnapshot } from '../../../../shared/onboarding-readiness'
import VoiceSelfCheck from './VoiceSelfCheck.vue'
import { getOnboardingApi } from '../onboardingApi'

vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('vue', async original => ({
  ...await original<typeof import('vue')>(),
  useSSRContext: () => ({ modules: new Set() }),
}))
vi.mock('@/i18n', () => ({
  t: (key: string, params?: Record<string, string>) => params ? [key, ...Object.values(params)].join(' ') : key,
}))
vi.mock('../onboardingApi', () => {
  const api = { snapshot: vi.fn(), runProbe: vi.fn(), reportDeviceProbe: vi.fn() }
  return { getOnboardingApi: () => api }
})

const setup = () => {
  const api = getOnboardingApi()
  const component = VoiceSelfCheck as unknown as {
    setup: (props: object, context: { expose: () => void }) => {
      checkDevice: (device: 'microphone' | 'speaker') => Promise<void>
      checkServices: () => Promise<void>
      results: Record<string, string>
      errors: Record<string, string>
      errorDetails: Record<string, string>
    }
  }
  const state = component.setup({}, { expose: vi.fn() })
  vi.mocked(api.snapshot).mockResolvedValue(snapshot('blocked'))
  return { api, state }
}

const snapshot = (state: OnboardingReadinessSnapshot['state']): OnboardingReadinessSnapshot => ({
  schemaVersion: 1, runId: 'run', revision: 1, state, operation: 'idle',
  readyForText: false, startedAt: null, completedAt: null,
  probes: (['asr.runtime', 'tts.status', 'llm.model_chat'] as const).map(id => ({
    id, label: id, status: id === 'llm.model_chat' ? 'failed' : 'ready',
    requiredForText: id === 'llm.model_chat', dependencies: [], timeoutMs: 0, message: '',
    evidence: {}, repairActionId: null,
  })),
})

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks() })

describe('voice self-check', () => {
  it('checks speech services independently of text readiness and keeps microphone feedback', async () => {
    const { api, state } = setup()
    const stop = vi.fn()
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    vi.mocked(api.reportDeviceProbe).mockResolvedValue(snapshot('blocked'))
    vi.mocked(api.runProbe).mockResolvedValue(snapshot('blocked'))

    await state.checkDevice('microphone')
    await state.checkServices()

    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
    expect(stop).toHaveBeenCalledOnce()
    expect(api.reportDeviceProbe).toHaveBeenCalledExactlyOnceWith({
      probeId: 'host.microphone', outcome: 'ready', messageCode: 'permission_granted',
    })
    expect(api.runProbe).toHaveBeenCalledExactlyOnceWith({ probeIds: ['asr.runtime', 'tts.status'] })
    expect(state.results).toMatchObject({
      microphone: 'onboarding.optional.microphonePassed',
      services: 'onboarding.voiceCheck.ready',
    })
  })

  it('reports cancellation even when previous voice rows are ready', async () => {
    const { api, state } = setup()
    vi.mocked(api.runProbe).mockResolvedValue(snapshot('cancelled'))
    await state.checkServices()
    expect(state.results.services).toBe('onboarding.voiceCheck.cancelled')
  })

  it('reports an in-progress scan without requesting a replacement', async () => {
    const { api, state } = setup()
    vi.mocked(api.snapshot).mockResolvedValue({ ...snapshot('running'), operation: 'probe_scan' })
    await state.checkServices()
    expect(api.runProbe).not.toHaveBeenCalled()
    expect(state.errors.services).toBe('onboarding.checking')
  })

  it('keeps the microphone or speaker failure actionable when reporting its diagnostic also fails', async () => {
    const { api, state } = setup()
    const audio = {
      state: 'running',
      resume: vi.fn().mockRejectedValue(new Error('audio device unavailable')),
      close: vi.fn(),
    }
    vi.stubGlobal('AudioContext', class {
      state = audio.state
      resume = audio.resume
      close = audio.close
    })
    vi.mocked(api.reportDeviceProbe).mockRejectedValue(new Error('report service unavailable'))

    await state.checkDevice('speaker')

    expect(state.errors.speaker).toBe('onboarding.optional.speakerFailed')
    expect(state.errorDetails.speaker).toContain('audio device unavailable')
    expect(state.errorDetails.speaker).toContain('report service unavailable')
  })
})
