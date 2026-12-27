import { settingsPanelTtsTokens } from '@/i18n/settingsPanelMessages'

export type TtsProviderPreset = 'genie-tts' | 'openai-compatible'
export type TtsProfile = {
  response_format: 'wav' | 'pcm'
  pcm_sample_rate: number
  genie_character: string
  genie_model_dir: string
  ref_audio: string
  ref_text: string
  lang: string
  device: 'cpu' | 'cuda'
  quality: string
  split: string
  mode: string
  save_mode: string
  provider: TtsProviderPreset
  base_url: string
  api_key: string
  model: string
  voice: string
  timeout: number
}

const stringValue = (value: unknown, fallback = ''): string => typeof value === 'string' ? value : fallback

export const createDefaultTtsProfile = (): TtsProfile => ({
  genie_character: '',
  genie_model_dir: '',
  ref_audio: '',
  ref_text: '',
  lang: 'ja',
  device: 'cpu',
  quality: settingsPanelTtsTokens.qualityFirst,
  split: settingsPanelTtsTokens.splitSmart,
  mode: settingsPanelTtsTokens.modeSerial,
  save_mode: settingsPanelTtsTokens.saveModeDisabled,
  provider: 'genie-tts',
  base_url: '',
  api_key: '',
  model: 'tts-1',
  voice: 'alloy',
  timeout: 60,
  response_format: 'wav',
  pcm_sample_rate: 24000,
})

export const sanitizeTtsProfile = (value?: Partial<TtsProfile> | null): TtsProfile => {
  const defaults = createDefaultTtsProfile()
  const device = stringValue(value?.device, defaults.device)
  return {
    genie_character: stringValue(value?.genie_character, defaults.genie_character),
    genie_model_dir: stringValue(value?.genie_model_dir, defaults.genie_model_dir),
    ref_audio: stringValue(value?.ref_audio, defaults.ref_audio),
    ref_text: stringValue(value?.ref_text, defaults.ref_text),
    lang: stringValue(value?.lang, defaults.lang),
    device: device === 'cuda' ? 'cuda' : 'cpu',
    quality: stringValue(value?.quality, defaults.quality),
    split: stringValue(value?.split, defaults.split),
    mode: stringValue(value?.mode, defaults.mode),
    save_mode: settingsPanelTtsTokens.saveModeDisabled,
    provider: value?.provider === 'openai-compatible' ? 'openai-compatible' : 'genie-tts',
    base_url: stringValue(value?.base_url, defaults.base_url),
    api_key: stringValue(value?.api_key, defaults.api_key),
    model: stringValue(value?.model, defaults.model),
    voice: stringValue(value?.voice, defaults.voice),
    timeout: Number.isFinite(Number(value?.timeout)) ? Math.max(1, Number(value?.timeout)) : defaults.timeout,
    response_format: value?.response_format === 'pcm' ? 'pcm' : 'wav',
    pcm_sample_rate: Number.isFinite(Number(value?.pcm_sample_rate))
      ? Math.max(8000, Math.min(192000, Math.round(Number(value?.pcm_sample_rate)))) : defaults.pcm_sample_rate,
  }
}

export const ttsRuntimePatchFromProfile = (profile: TtsProfile): Record<string, unknown> => ({
  genie_character: profile.genie_character,
  genie_model_dir: profile.genie_model_dir,
  ref_audio: profile.ref_audio,
  ref_text: profile.ref_text,
  lang: profile.lang,
  device: profile.device,
  quality: profile.quality,
  split: profile.split,
  mode: profile.mode,
  save_mode: profile.save_mode,
  provider: profile.provider,
  base_url: profile.base_url,
  api_key: profile.api_key,
  model: profile.model,
  voice: profile.voice,
  timeout: profile.timeout,
  response_format: profile.response_format,
  pcm_sample_rate: profile.pcm_sample_rate,
})
