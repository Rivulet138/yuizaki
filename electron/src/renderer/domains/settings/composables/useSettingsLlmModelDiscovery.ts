import { computed, ref, type Ref } from 'vue'
import type { LlmModelsRequest, LlmModelsResponse } from '@/api/clients/settings-client'
import type { DomainRequestState } from '@/shared/composables/useDomainRequest'
import { normalizeOpenAiBaseUrl, shouldAutoDiscoverLlmModels } from '../llmDiscovery'
import { choosePreferredLlmModel } from '../llmProviders'
import type { LlmProviderPreset } from '../llmProviders'
import type { t as translate } from '@/i18n'
type LlmModelDiscoveryOptions = {
  forceAutoSelect?: boolean
  manual?: boolean
}
interface SettingsLlmModelDiscoveryDependencies {
  form: {
    llm: { base_url: string; api_key: string; model: string; timeout: number }
  }
  llmProviderPreset: Ref<LlmProviderPreset>
  llmProviderNeedsApiKey: Readonly<Ref<boolean>>
  llmApiKeyStored: Ref<boolean>
  llmModels: Ref<string[]>
  llmModelsRequest: DomainRequestState<LlmModelsResponse>
  loadLlmModels: (payload: LlmModelsRequest) => Promise<LlmModelsResponse | null>
  flushPendingSave: () => Promise<boolean>
  isUnmounted: () => boolean
  isSectionVisible: () => boolean
  saveLlmField: (field: 'model', value: string) => void
  translate: typeof translate
}
export const useSettingsLlmModelDiscovery = (deps: SettingsLlmModelDiscoveryDependencies) => {
  const {
    form,
    llmProviderPreset,
    llmProviderNeedsApiKey,
    llmApiKeyStored,
    llmModels,
    llmModelsRequest,
    loadLlmModels,
    flushPendingSave,
    saveLlmField,
    translate: t,
  } = deps
  const SETTINGS_SECRET_MASK = '********'
  let modelDiscoveryTimeout: ReturnType<typeof setTimeout> | null = null
  let modelDiscoveryRun = 0
  let lastLlmModelDiscoveryKey = ''
  let activeLlmModelDiscoveryKey: string | null = null
  let scheduledLlmModelDiscoveryKey: string | null = null
  const suppressModelDiscovery = ref(false)
  const llmModelStatus = ref('')
  const llmModelAutoSelected = ref(false)
  const invalidateLlmModelDiscovery = (options: { preserveLast?: boolean } = {}) => {
    modelDiscoveryRun += 1
    activeLlmModelDiscoveryKey = null
    scheduledLlmModelDiscoveryKey = null
    if (!options.preserveLast) lastLlmModelDiscoveryKey = ''
    if (modelDiscoveryTimeout) clearTimeout(modelDiscoveryTimeout)
    modelDiscoveryTimeout = null
    llmModelsRequest.reset()
  }
  const canAutoDiscoverLlmModels = computed(() => {
    return shouldAutoDiscoverLlmModels(
      form.llm.base_url,
      llmProviderNeedsApiKey.value ? form.llm.api_key || (llmApiKeyStored.value ? SETTINGS_SECRET_MASK : '') : '',
    )
  })
  const shouldAutoSelectLlmModel = (models: string[], options?: LlmModelDiscoveryOptions): boolean => {
    const current = form.llm.model.trim()
    if (options?.forceAutoSelect) return true
    if (!current) return true
    return !models.includes(current)
  }
  const applyDetectedLlmModel = (models: string[], options?: LlmModelDiscoveryOptions) => {
    if (!shouldAutoSelectLlmModel(models, options)) {
      llmModelAutoSelected.value = false
      return
    }
    const nextModel = choosePreferredLlmModel(models, llmProviderPreset.value)
    if (!nextModel || form.llm.model.trim() === nextModel) return
    form.llm.model = nextModel
    llmModelAutoSelected.value = true
    saveLlmField('model', nextModel)
  }
  const llmModelDiscoveryKey = (): string =>
    JSON.stringify([
      llmProviderPreset.value,
      normalizeOpenAiBaseUrl(form.llm.base_url),
      llmProviderNeedsApiKey.value
        ? form.llm.api_key.trim() || (llmApiKeyStored.value ? SETTINGS_SECRET_MASK : '')
        : '',
      form.llm.timeout,
    ])
  const discoverLlmModels = async (options?: LlmModelDiscoveryOptions) => {
    if (!options?.manual && !deps.isSectionVisible()) return
    if (modelDiscoveryTimeout) clearTimeout(modelDiscoveryTimeout)
    modelDiscoveryTimeout = null
    if (!(await flushPendingSave()) || deps.isUnmounted()) return
    if (!options?.manual && !deps.isSectionVisible()) return
    const baseUrl = normalizeOpenAiBaseUrl(form.llm.base_url)
    const provider = llmProviderPreset.value
    const apiKey = llmProviderNeedsApiKey.value
      ? form.llm.api_key.trim() || (llmApiKeyStored.value ? SETTINGS_SECRET_MASK : '')
      : ''
    const timeout = form.llm.timeout
    const modelBeforeLookup = form.llm.model
    const discoveryKey = llmModelDiscoveryKey()
    if (!options?.manual && activeLlmModelDiscoveryKey === discoveryKey && llmModelsRequest.loading) return
    const runId = ++modelDiscoveryRun
    activeLlmModelDiscoveryKey = discoveryKey
    if (!baseUrl) {
      activeLlmModelDiscoveryKey = null
      llmModels.value = []
      llmModelStatus.value = ''
      llmModelAutoSelected.value = false
      llmModelsRequest.reset()
      return
    }
    if (!options?.manual && !canAutoDiscoverLlmModels.value) {
      activeLlmModelDiscoveryKey = null
      llmModels.value = []
      llmModelStatus.value = t('settings.llm.modelsSkippedNoKey')
      llmModelAutoSelected.value = false
      llmModelsRequest.reset()
      return
    }
    const result = await loadLlmModels({
      provider,
      base_url: baseUrl,
      api_key: apiKey,
      timeout,
    })
    const currentApiKey = llmProviderNeedsApiKey.value
      ? form.llm.api_key.trim() || (llmApiKeyStored.value ? SETTINGS_SECRET_MASK : '')
      : ''
    if (
      runId !== modelDiscoveryRun ||
      provider !== llmProviderPreset.value ||
      baseUrl !== normalizeOpenAiBaseUrl(form.llm.base_url) ||
      apiKey !== currentApiKey ||
      timeout !== form.llm.timeout
    )
      return
    activeLlmModelDiscoveryKey = null
    lastLlmModelDiscoveryKey = discoveryKey
    if (result?.ok) {
      llmModels.value = result.models
      if (form.llm.model === modelBeforeLookup) applyDetectedLlmModel(result.models, options)
      llmModelStatus.value = result.models.length
        ? t('settings.llm.modelsDetected', {
            count: result.models.length,
            selected: llmModelAutoSelected.value ? t('settings.llm.modelsSelected', { model: form.llm.model }) : '',
          })
        : t('settings.llm.modelsEmpty')
    } else if (result) {
      llmModels.value = []
      llmModelStatus.value = t('settings.llm.modelsFailed')
      llmModelAutoSelected.value = false
    }
    if (result?.message && (!result.ok || !result.models.length)) {
      console.info('[Settings] Model list lookup:', result.message)
    }
  }
  const scheduleLlmModelDiscovery = (options?: LlmModelDiscoveryOptions) => {
    if (suppressModelDiscovery.value || (!options?.manual && !deps.isSectionVisible())) return
    const discoveryKey = llmModelDiscoveryKey()
    if (
      !options?.manual &&
      (discoveryKey === lastLlmModelDiscoveryKey ||
        discoveryKey === activeLlmModelDiscoveryKey ||
        discoveryKey === scheduledLlmModelDiscoveryKey)
    )
      return
    invalidateLlmModelDiscovery()
    if (!normalizeOpenAiBaseUrl(form.llm.base_url)) {
      llmModels.value = []
      llmModelStatus.value = ''
      llmModelAutoSelected.value = false
      llmModelsRequest.reset()
      lastLlmModelDiscoveryKey = discoveryKey
      return
    }
    if (!options?.manual && !canAutoDiscoverLlmModels.value) {
      llmModels.value = []
      llmModelStatus.value = t('settings.llm.modelsSkippedNoKey')
      llmModelAutoSelected.value = false
      llmModelsRequest.reset()
      lastLlmModelDiscoveryKey = discoveryKey
      return
    }
    scheduledLlmModelDiscoveryKey = discoveryKey
    modelDiscoveryTimeout = setTimeout(() => {
      modelDiscoveryTimeout = null
      scheduledLlmModelDiscoveryKey = null
      void discoverLlmModels(options)
    }, 650)
  }
  const stopLlmModelDiscoveryTimer = () => {
    if (modelDiscoveryTimeout) clearTimeout(modelDiscoveryTimeout)
    modelDiscoveryTimeout = null
  }
  const scheduleLlmApiKeyDiscovery = () => {
    invalidateLlmModelDiscovery()
    modelDiscoveryTimeout = setTimeout(async () => {
      modelDiscoveryTimeout = null
      await discoverLlmModels({ manual: false })
    }, 700)
  }
  return {
    llmModelStatus,
    llmModelAutoSelected,
    suppressModelDiscovery,
    canAutoDiscoverLlmModels,
    invalidateLlmModelDiscovery,
    discoverLlmModels,
    scheduleLlmModelDiscovery,
    scheduleLlmApiKeyDiscovery,
    stopLlmModelDiscoveryTimer,
  }
}
