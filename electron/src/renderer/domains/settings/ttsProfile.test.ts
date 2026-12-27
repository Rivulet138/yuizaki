import { describe, expect, it } from 'vitest'
import { settingsPanelTtsTokens } from '@/i18n/settingsPanelMessages'
import { createDefaultTtsProfile, sanitizeTtsProfile, ttsRuntimePatchFromProfile } from './ttsProfile'

describe('TTS profile normalization', () => {
  it('uses stable defaults and disables profile persistence', () => {
    const profile = createDefaultTtsProfile()
    expect(profile.provider).toBe('genie-tts')
    expect(profile.save_mode).toBe(settingsPanelTtsTokens.saveModeDisabled)
    expect(profile.pcm_sample_rate).toBe(24000)
  })

  it('bounds numeric values and normalizes provider and device values', () => {
    const profile = sanitizeTtsProfile({
      provider: 'invalid' as never,
      device: 'gpu' as never,
      timeout: -4,
      pcm_sample_rate: 300000,
      response_format: 'raw' as never,
    })
    expect(profile.provider).toBe('genie-tts')
    expect(profile.device).toBe('cpu')
    expect(profile.timeout).toBe(1)
    expect(profile.pcm_sample_rate).toBe(192000)
    expect(profile.response_format).toBe('wav')
  })

  it('projects all normalized profile fields into the runtime patch', () => {
    const profile = sanitizeTtsProfile({ api_key: 'secret', provider: 'openai-compatible' })
    expect(ttsRuntimePatchFromProfile(profile)).toEqual(profile)
  })
})
