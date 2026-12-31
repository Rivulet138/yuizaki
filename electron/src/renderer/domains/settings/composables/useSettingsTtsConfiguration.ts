import { computed, type Ref } from 'vue'
import { t } from '@/i18n'
import type { GenieCharacterResource } from '@/api/clients/settings-client'
import { settingsPanelTtsTokens as TTS_CONTRACT_VALUES } from '@/i18n/settingsPanelMessages'
import { sanitizeTtsProfile, ttsRuntimePatchFromProfile, type TtsProfile } from '../ttsProfile'

type SettingsPatch = Record<string, unknown>
type TtsProfileField = keyof TtsProfile
type SaveFieldOptions = { flush?: boolean }
type SettingsTtsConfigurationDependencies = {
  form: { tts: TtsProfile }
  genieCharacters: Ref<GenieCharacterResource[]>
  debouncedSave: (patch: SettingsPatch) => void
  flushPendingSave: () => Promise<boolean>
}

export const useSettingsTtsConfiguration = (deps: SettingsTtsConfigurationDependencies) => {
  const { form, genieCharacters, debouncedSave, flushPendingSave } = deps
  const snapshotTtsProfile = (): TtsProfile => sanitizeTtsProfile({
    ...form.tts,
  })

  const applyTtsProfileToForm = (profile: TtsProfile) => {
    form.tts.genie_character = profile.genie_character
    form.tts.genie_model_dir = profile.genie_model_dir
    form.tts.ref_audio = profile.ref_audio
    form.tts.ref_text = profile.ref_text
    form.tts.lang = profile.lang
    form.tts.device = profile.device
    form.tts.quality = profile.quality
    form.tts.split = profile.split
    form.tts.mode = profile.mode
    form.tts.save_mode = profile.save_mode
    form.tts.provider = profile.provider
    form.tts.base_url = profile.base_url
    form.tts.api_key = profile.api_key
    form.tts.model = profile.model
    form.tts.voice = profile.voice
    form.tts.timeout = profile.timeout
    form.tts.response_format = profile.response_format
    form.tts.pcm_sample_rate = profile.pcm_sample_rate
  }

  const saveActiveTtsPatch = (patch: SettingsPatch) => {
    const activeProfile = snapshotTtsProfile()
    const runtimePatch: SettingsPatch = { ...ttsRuntimePatchFromProfile(activeProfile), ...patch, save_mode: TTS_CONTRACT_VALUES.saveModeDisabled }
    if (!Object.prototype.hasOwnProperty.call(patch, 'api_key') || activeProfile.provider !== 'openai-compatible') delete runtimePatch.api_key
    debouncedSave({ tts: runtimePatch })
  }

  const selectedGenieCharacter = computed(() => genieCharacters.value.find((item) => item.id === form.tts.genie_character) || null)

  const genieCharacterOptionLabel = (character: GenieCharacterResource): string => (
    character.ready ? character.label : `${character.label} · ${t('settings.tts.resourceIncomplete')}`
  )

  const selectGenieCharacter = (value: unknown) => {
    const selected = genieCharacters.value.find((item) => item.id === String(value || ''))
    if (!selected) {
      saveTtsField('genie_character', value)
      return
    }
    form.tts.genie_character = selected.id
    form.tts.genie_model_dir = selected.model_dir
    form.tts.ref_audio = selected.ref_audio
    form.tts.ref_text = selected.ref_text
    saveActiveTtsPatch({
      genie_character: selected.id,
      genie_model_dir: selected.model_dir,
      ref_audio: selected.ref_audio,
      ref_text: selected.ref_text,
    })
    void flushPendingSave()
  }

  const setTtsFormField = (field: TtsProfileField, value: unknown) => {
    if (field === 'response_format') {
      form.tts.response_format = value === 'pcm' ? 'pcm' : 'wav'
      return
    }
    if (field === 'pcm_sample_rate') {
      form.tts.pcm_sample_rate = Math.max(8000, Math.min(192000, Math.round(Number(value) || 24000)))
      return
    }
    if (field === 'provider') {
      form.tts.provider = value === 'openai-compatible' ? 'openai-compatible' : 'genie-tts'
      return
    }
    if (field === 'device') {
      form.tts.device = value === 'cuda' ? 'cuda' : 'cpu'
      return
    }
    if (field === 'save_mode') {
      form.tts.save_mode = TTS_CONTRACT_VALUES.saveModeDisabled
      return
    }
    if (field === 'timeout') {
      form.tts.timeout = Number(value)
      return
    }
    form.tts[field] = String(value ?? '')
  }

  const flushTtsSave = () => {
    void flushPendingSave()
  }

  const saveTtsField = (field: TtsProfileField, value: unknown, options?: SaveFieldOptions) => {
    setTtsFormField(field, value)
    saveActiveTtsPatch({ [field]: value })
    if (options?.flush) flushTtsSave()
  }

  const ttsProfileHasRunnableConfig = (profile: TtsProfile): boolean => {
    if (profile.provider === 'openai-compatible') return Boolean(profile.base_url.trim() && profile.model.trim() && profile.voice.trim())
    return Boolean(profile.genie_character.trim() || (profile.ref_audio.trim() && profile.ref_text.trim()))
  }

  const hasTtsVoice = computed(() => {
    return ttsProfileHasRunnableConfig(sanitizeTtsProfile(form.tts))
  })

  return {
    applyTtsProfileToForm,
    selectedGenieCharacter,
    genieCharacterOptionLabel,
    selectGenieCharacter,
    flushTtsSave,
    saveTtsField,
    hasTtsVoice,
  }
}
