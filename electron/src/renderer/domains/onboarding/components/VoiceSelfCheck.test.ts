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
  const api = { reportDeviceProbe: vi.fn() }
  return { getOnboardingApi: () => api }
})

const setup = () => {
  const api = getOnboardingApi()
  const component = VoiceSelfCheck as unknown as {
    setup: (props: object, context: { expose: () => void; emit: () => void }) => {
      checkDevice: (device: 'microphone' | 'speaker') => Promise<void>
      results: Record<string, string>
      errors: Record<string, string>
      errorDetails: Record<string, string>
    }
  }
  const state = component.setup({}, { expose: vi.fn(), emit: vi.fn() })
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
  it('reports microphone permission and releases the device', async () => {
    const { api, state } = setup()
    const stop = vi.fn()
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    vi.mocked(api.reportDeviceProbe).mockResolvedValue(snapshot('blocked'))

    await state.checkDevice('microphone')

    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
    expect(stop).toHaveBeenCalledOnce()
    expect(api.reportDeviceProbe).toHaveBeenCalledExactlyOnceWith({
      probeId: 'host.microphone', outcome: 'ready', messageCode: 'permission_granted',
    })
    expect(state.results).toMatchObject({
      microphone: 'onboarding.optional.microphonePassed',
    })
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
