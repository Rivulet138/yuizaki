import { computed, ref, watch } from 'vue'
import { settingsClient } from '@/api/client'
import type { LlmSettingsResponse } from '@/api/clients/settings-client'

export type ChatModelDiscoverySettings = Pick<
  LlmSettingsResponse,
  'provider' | 'base_url' | 'api_key' | 'timeout' | 'model'
>

type ModelDiscoveryOptions = {
  llm: ChatModelDiscoverySettings
  chatOptions: { model: string }
}

export function useChatModelDiscovery({ llm, chatOptions }: ModelDiscoveryOptions) {
  const modelOptions = ref<string[]>([])
  const modelsLoading = ref(false)
  const modelOptionsProviderKey = ref('')
  let modelOptionsRequestRevision = 0
  const modelDiscoveryKey = computed(() => [
    llm.provider,
    llm.base_url,
    llm.api_key,
    llm.timeout,
  ].join('\u0000'))

  watch(modelDiscoveryKey, (_, previous) => {
    if (!previous) return
    modelOptionsRequestRevision += 1
    modelsLoading.value = false
    modelOptions.value = []
    modelOptionsProviderKey.value = ''
  })

  const refreshModelOptions = async (force = false) => {
    if (modelsLoading.value) return
    const providerKey = modelDiscoveryKey.value
    if (!force && modelOptionsProviderKey.value === providerKey && modelOptions.value.length) {
      modelOptions.value = Array.from(new Set([
        ...modelOptions.value,
        llm.model,
        chatOptions.model,
      ].filter(Boolean)))
      return
    }
    const requestRevision = ++modelOptionsRequestRevision
    modelsLoading.value = true
    let loaded = false
    try {
      const baseUrl = llm.base_url.trim()
      const isLocalProvider = /^https?:\/\/(localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(baseUrl)
      // Do not probe a remote provider until credentials exist. This keeps first-run
      // startup local and avoids a needless upstream timeout in the chat surface.
      if (!baseUrl || (!llm.api_key.trim() && !isLocalProvider)) {
        modelOptions.value = [llm.model, chatOptions.model].filter((item): item is string => Boolean(item))
        loaded = true
        return
      }
      const result = await settingsClient.listLlmModels({
        base_url: llm.base_url,
        api_key: llm.api_key,
        timeout: llm.timeout,
      })
      if (requestRevision !== modelOptionsRequestRevision || providerKey !== modelDiscoveryKey.value) return
      const merged = new Set([llm.model, chatOptions.model, ...(result.models || [])].filter(Boolean) as string[])
      modelOptions.value = Array.from(merged)
      loaded = true
    } catch (error) {
      if (requestRevision !== modelOptionsRequestRevision || providerKey !== modelDiscoveryKey.value) return
      console.warn('[ChatPanel] failed to load LLM models:', error)
      modelOptions.value = [llm.model, chatOptions.model].filter((item): item is string => Boolean(item))
    } finally {
      if (requestRevision === modelOptionsRequestRevision) {
        if (loaded) modelOptionsProviderKey.value = providerKey
        modelsLoading.value = false
      }
    }
  }

  return { modelOptions, modelsLoading, refreshModelOptions }
}
