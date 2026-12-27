import { computed, type Ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { t } from '@/i18n'
import { resolveGenerationCapabilities } from '@/../shared/llm-generation-parameters'
import { normalizeOpenAiBaseUrl } from '../llmDiscovery'
import { LLM_PROVIDER_BASE_URLS, getLlmProviderOptions, inferLlmProviderPreset, type LlmProviderPreset } from '../llmProviders'
import { KEYLESS_LLM_PROVIDERS, defaultLlmProfile, llmProfileNeedsApiKey, llmRuntimePatchFromProfile, sanitizeLlmProfile, type LlmProfile } from '../llmProfile'
import { buildRecommendedLlmSettings, updateLlmGenerationParameter, type LlmGenerationForm } from '../llmGenerationSettings'
import type { useSettingsLlmModelDiscovery } from './useSettingsLlmModelDiscovery'

type SettingsPatch = Record<string, unknown>
type LlmProfileField = keyof LlmProfile
type SettingsLlmConfigurationDependencies = Pick<ReturnType<typeof useSettingsLlmModelDiscovery>,
  'llmModelStatus' | 'llmModelAutoSelected' | 'scheduleLlmModelDiscovery' | 'scheduleLlmApiKeyDiscovery'> & {
  form: { llm: LlmProfile & { profile_id: string; fallback_profile_ids: string[]; request_max_retries: number } }
  llmProviderPreset: Ref<LlmProviderPreset>
  llmProfiles: Record<string, LlmProfile>
  llmApiKeyStored: Ref<boolean>
  llmModels: Ref<string[]>
  debouncedSave: (patch: SettingsPatch) => void
}

export const useSettingsLlmConfiguration = (deps: SettingsLlmConfigurationDependencies) => {
  const { form, llmProviderPreset, llmProfiles, llmApiKeyStored, llmModels,
    llmModelStatus, llmModelAutoSelected, scheduleLlmModelDiscovery,
    scheduleLlmApiKeyDiscovery, debouncedSave } = deps
  const SETTINGS_SECRET_MASK = '********'
  const llmGenerationCapabilities = computed(() => resolveGenerationCapabilities(llmProviderPreset.value, form.llm.model))
  const updateLlmParameter = (parameter: Parameters<typeof updateLlmGenerationParameter>[1], value: unknown) => {
    updateLlmGenerationParameter(form.llm, parameter, value)
  }
  const updateLlmLimit = (
    field: 'context_max_tokens' | 'default_max_output_tokens' | 'timeout',
    value: unknown,
  ) => {
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) return
    const generationForm: LlmGenerationForm = form.llm
    generationForm[field] = value as number
  }
  const llmProviderOptions = computed(() => getLlmProviderOptions(t('common.custom')))
  const activeLlmProfileLabel = computed(() => (
    llmProviderOptions.value.find((item) => item.value === llmProviderPreset.value)?.label || t('common.custom')
  ))
  const llmProviderNeedsApiKey = computed(() => llmProfileNeedsApiKey({
    provider: llmProviderPreset.value,
    base_url: form.llm.base_url,
  }))
  const llmApiKeyTagLabel = computed(() => {
    if (!llmProviderNeedsApiKey.value) return t('settings.llm.apiKeyNotRequired')
    return form.llm.api_key.trim() || llmApiKeyStored.value ? t('settings.llm.apiKeySavedTag') : t('settings.llm.apiKeyMissing')
  })
  const llmApiKeyPlaceholder = computed(() => llmApiKeyStored.value ? t('settings.llm.apiKeyPlaceholder') : '')
  const snapshotLlmProfile = (provider = llmProviderPreset.value): LlmProfile => sanitizeLlmProfile(provider, form.llm)

  const applyLlmProfileToForm = (profile: LlmProfile) => {
    form.llm.provider = profile.provider
    form.llm.base_url = profile.base_url
    const masked = profile.api_key === SETTINGS_SECRET_MASK
    form.llm.api_key = KEYLESS_LLM_PROVIDERS.has(profile.provider) || masked ? '' : profile.api_key
    llmApiKeyStored.value = !KEYLESS_LLM_PROVIDERS.has(profile.provider) && (masked || Boolean(profile.api_key.trim()))
    form.llm.model = profile.model
    form.llm.temperature = profile.temperature
    form.llm.top_p = profile.top_p
    form.llm.top_k = profile.top_k
    form.llm.min_p = profile.min_p
    form.llm.frequency_penalty = profile.frequency_penalty
    form.llm.presence_penalty = profile.presence_penalty
    form.llm.repetition_penalty = profile.repetition_penalty
    form.llm.timeout = profile.timeout
    form.llm.context_max_tokens = profile.context_max_tokens
    form.llm.default_max_output_tokens = profile.default_max_output_tokens
  }

  const snapshotActiveLlmProfile = (): LlmProfile => {
    const profile = snapshotLlmProfile()
    if (!profile.api_key && llmApiKeyStored.value) profile.api_key = SETTINGS_SECRET_MASK
    return profile
  }

  const saveActiveLlmPatch = (patch: SettingsPatch, options: { includeProfileId?: boolean } = {}) => {
    const profileId = form.llm.profile_id || llmProviderPreset.value
    form.llm.profile_id = profileId
    llmProfiles[profileId] = snapshotActiveLlmProfile()
    const llmPatch: SettingsPatch = {
      ...patch,
      profiles: { [profileId]: { ...patch } },
    }
    if (options.includeProfileId) llmPatch.profile_id = profileId
    debouncedSave({ llm: llmPatch })
  }

  const saveLlmRouting = () => {
    form.llm.fallback_profile_ids = form.llm.fallback_profile_ids.filter(id => id !== form.llm.profile_id)
    debouncedSave({ llm: {
      fallback_profile_ids: [...form.llm.fallback_profile_ids],
      request_max_retries: form.llm.request_max_retries,
    } })
  }

  const selectLlmProfile = (value: string | number | boolean) => {
    const id = String(value)
    const profile = llmProfiles[id]
    if (!profile) return
    // v-model changes the ID first, so the previous profile is captured on every field save.
    form.llm.profile_id = id
    llmProviderPreset.value = profile.provider
    applyLlmProfileToForm(profile)
    llmModels.value = []
    llmModelStatus.value = ''
    llmModelAutoSelected.value = false
    saveActiveLlmPatch(llmRuntimePatchFromProfile(profile), { includeProfileId: true })
    saveLlmRouting()
    scheduleLlmModelDiscovery({ manual: false })
  }

  const createLlmProfile = () => {
    let index = 1
    while (llmProfiles[`custom-${index}`]) index += 1
    const id = `custom-${index}`
    llmProfiles[id] = defaultLlmProfile('custom')
    selectLlmProfile(id)
  }

  const applyRecommendedLlmSettings = () => {
    const recommended = buildRecommendedLlmSettings(llmGenerationCapabilities.value, form.llm.model)
    Object.assign(form.llm, recommended)
    saveActiveLlmPatch(recommended)
  }

  const saveLlmField = (field: LlmProfileField, value: unknown) => {
    if (field === 'api_key' && !llmProviderNeedsApiKey.value) {
      form.llm.api_key = ''
      saveActiveLlmPatch({ api_key: '' })
      return
    }
    saveActiveLlmPatch({ [field]: value })
  }

  const handleLlmApiKeyFocus = () => {
    if (form.llm.api_key === SETTINGS_SECRET_MASK) form.llm.api_key = ''
  }
  const applyLlmProviderPreset = (value: string | number | boolean) => {
    const preset = String(value) as LlmProviderPreset
    if (!(preset in LLM_PROVIDER_BASE_URLS)) {
      llmProviderPreset.value = 'custom'
      return
    }

    if (preset === llmProviderPreset.value) return
    llmProfiles[form.llm.profile_id] = snapshotActiveLlmProfile()
    llmProviderPreset.value = preset
    const nextProfile = defaultLlmProfile(preset)
    applyLlmProfileToForm(nextProfile)
    llmProfiles[form.llm.profile_id] = nextProfile
    llmModelAutoSelected.value = false
    llmModels.value = []
    llmModelStatus.value = ''
    saveActiveLlmPatch(llmRuntimePatchFromProfile(nextProfile))
    scheduleLlmModelDiscovery({ manual: false })
  }

  const resetCurrentLlmProfile = async () => {
    try {
      await ElMessageBox.confirm(
        t('settings.confirm.resetProviderProfileMessage', { provider: activeLlmProfileLabel.value }),
        t('settings.confirm.resetProviderProfileTitle'),
        {
          confirmButtonText: t('common.reset'),
          cancelButtonText: t('common.cancel'),
          type: 'warning',
        },
      )
    } catch {
      return
    }

    const provider = llmProviderPreset.value
    const nextProfile = defaultLlmProfile(provider)
    llmProfiles[form.llm.profile_id] = nextProfile
    applyLlmProfileToForm(nextProfile)
    llmModels.value = []
    llmModelStatus.value = ''
    llmModelAutoSelected.value = false
    saveActiveLlmPatch(llmRuntimePatchFromProfile(nextProfile))
    scheduleLlmModelDiscovery({ manual: false })
    ElMessage.success(t('settings.messages.providerProfileReset'))
  }
  const handleLlmEndpointChange = (field: 'base_url' | 'api_key', value: string | number | boolean) => {
    if (field === 'base_url') {
      const normalizedBaseUrl = normalizeOpenAiBaseUrl(String(value ?? ''))
      const inferredProvider = inferLlmProviderPreset(normalizedBaseUrl)
      llmProviderPreset.value = inferredProvider
      form.llm.base_url = normalizedBaseUrl
      form.llm.provider = inferredProvider
      if (!llmProviderNeedsApiKey.value) {
        form.llm.api_key = ''
      }
      llmModelAutoSelected.value = false
      saveActiveLlmPatch({
        provider: llmProviderPreset.value,
        base_url: normalizedBaseUrl,
        api_key: form.llm.api_key,
      })
      scheduleLlmModelDiscovery({ manual: false })
      return
    }
    llmModelAutoSelected.value = false
    form.llm.api_key = llmProviderNeedsApiKey.value ? String(value ?? '') : ''
    if (form.llm.api_key.trim()) llmApiKeyStored.value = true
    saveLlmField(field, form.llm.api_key)
    if (field === 'api_key') {
      scheduleLlmApiKeyDiscovery()
      return
    }
    scheduleLlmModelDiscovery({ manual: false })
  }

  return {
    llmGenerationCapabilities,
    updateLlmParameter,
    updateLlmLimit,
    llmProviderOptions,
    llmProviderNeedsApiKey,
    llmApiKeyTagLabel,
    llmApiKeyPlaceholder,
    applyLlmProfileToForm,
    saveActiveLlmPatch,
    saveLlmRouting,
    selectLlmProfile,
    createLlmProfile,
    applyRecommendedLlmSettings,
    saveLlmField,
    handleLlmApiKeyFocus,
    applyLlmProviderPreset,
    resetCurrentLlmProfile,
    handleLlmEndpointChange,
    snapshotLlmProfile,
  }
}
