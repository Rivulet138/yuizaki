import { computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from '@/i18n'
import type { useChatStore } from '@/stores/chatStore'
import { isBuiltinDailyPrompt, isBuiltinWorkPrompt, type useWorkspaceStore } from '@/stores/workspaceStore'
import type { useSettingsStore } from '@/state/settingsStore'
import { DEFAULT_LLM_MAX_OUTPUT_TOKENS } from '@/../shared/runtime-defaults'
import { normalizeGenerationValue, resolveGenerationCapabilities, type GenerationParameter } from '@/../shared/llm-generation-parameters'
import type { ChatOptions } from '@/../shared/types'
import type { WorkspacePromptMode } from '@/../shared/workspace'
import type { ChatRuntimeSettingsModel } from '../components/ChatRuntimeSettings.vue'
import { useChatModelDiscovery } from './useChatModelDiscovery'

type ReasoningOption = NonNullable<ChatOptions['reasoning_effort']>
type ResponseModeOption = NonNullable<ChatOptions['response_mode']>
type PromptModeOption = WorkspacePromptMode
type RequiredChatOptions = ChatOptions & {
  model: string
  temperature: number
  top_p: number
  top_k: number
  min_p: number
  frequency_penalty: number
  presence_penalty: number
  repetition_penalty: number
  max_tokens: number
  reasoning_effort: ReasoningOption
  response_mode: ResponseModeOption
  voice_mode: 'push-to-talk' | 'continuous'
  vad_eagerness: 'low' | 'medium' | 'high' | 'auto'
  audio_input_device_id: string
  mcp_enabled: boolean
  web_search_enabled: boolean
  tts_enabled: boolean
  pet_link_enabled: boolean
  translation_target: string
  prompt_mode: PromptModeOption
}

type ChatRuntimeOptionsDependencies = {
  chatStore: ReturnType<typeof useChatStore>
  settingsStore: ReturnType<typeof useSettingsStore>
  workspaceStore: ReturnType<typeof useWorkspaceStore>
}

export function useChatRuntimeOptions({ chatStore, settingsStore, workspaceStore }: ChatRuntimeOptionsDependencies) {
  const { t } = useI18n()
  const route = useRoute()
  const router = useRouter()
  const chatOptions = chatStore.chatOptions as RequiredChatOptions
  const { modelOptions, modelsLoading, refreshModelOptions } = useChatModelDiscovery({ llm: settingsStore.state.llm, chatOptions })

  const generationCapabilities = computed(() => resolveGenerationCapabilities(
    settingsStore.state.llm.provider,
    chatOptions.model || settingsStore.state.llm.model,
    chatOptions.reasoning_effort,
  ))
  const reasoningOptions = computed<Array<{ label: string; value: ReasoningOption }>>(() => [
    { label: t('chat.reasoning.default'), value: 'default' },
    ...generationCapabilities.value.reasoningEfforts.map((value) => {
      const key = value === 'none' ? 'chat.reasoning.none' : `chat.feedback.reasoning.${value}`
      const label = t(key)
      return { label: label === key ? t('chat.feedback.reasoning.other') : label, value: value as ReasoningOption }
    }),
  ])
  const runtimeChatOptions = computed(() => {
    const options = { ...chatOptions }
    for (const [field, range] of Object.entries(generationCapabilities.value.parameters)) {
      const parameter = field as GenerationParameter
      // Zero keeps the model's default top-k; the request adapter omits it.
      if (parameter !== 'top_k' || options.top_k !== 0) options[parameter] = normalizeGenerationValue(options[parameter], range)
    }
    if (!reasoningOptions.value.some((option) => option.value === options.reasoning_effort)) options.reasoning_effort = 'default'
    return options
  })
  watch(() => [settingsStore.state.llm.provider, settingsStore.state.llm.base_url], () => {
    chatStore.setChatOptions({ model: '', reasoning_effort: 'default' })
  })
  watch(() => [settingsStore.state.llm.provider, chatOptions.model || settingsStore.state.llm.model], () => {
    if (!reasoningOptions.value.some((option) => option.value === chatOptions.reasoning_effort)) {
      chatStore.setChatOptions({ reasoning_effort: 'default' })
    }
  }, { immediate: true })

  const responseModeOptions = computed<Array<{ label: string; value: ResponseModeOption }>>(() => [
    { label: t('chat.response.instant'), value: 'instant' },
    { label: t('chat.response.balanced'), value: 'balanced' },
    { label: t('chat.response.deep'), value: 'deep' },
  ])

  const pendingAssistantLabel = computed(() => {
    if (chatOptions.reasoning_effort && !['none', 'default'].includes(chatOptions.reasoning_effort)) return t('chat.status.thinking')
    return t('chat.status.waiting')
  })

  const effectiveModelLabel = computed(() => chatOptions.model || settingsStore.state.llm.model || t('chat.model.default'))

  const openPromptPanel = () => {
    const workspaceId = String(route.params.workspaceId || workspaceStore.activeWorkspaceId || 'default')
    void router.push(`/w/${encodeURIComponent(workspaceId)}/prompt`)
  }
  const activePromptProfile = computed(() => ({
    mode: workspaceStore.activeWorkspace.context.promptMode || 'auto',
    promptEngineering: workspaceStore.activeWorkspace.context.promptEngineering,
    roleCard: workspaceStore.activeWorkspace.context.roleCard,
    worldBook: workspaceStore.activeWorkspace.context.worldBook,
  }))
  const roleCardHasContent = computed(() => {
    const roleCard = workspaceStore.activeWorkspace.context.roleCard
    return roleCard.enabled !== false && [
      roleCard.name,
      roleCard.description,
      roleCard.personality,
      roleCard.scenario,
      roleCard.instructions,
      roleCard.firstMessage,
      roleCard.exampleDialogue,
      ...(roleCard.alternateGreetings || []),
    ].some((value) => value?.trim())
  })
  const basePromptCustomized = computed(() => {
    const promptEngineering = workspaceStore.activeWorkspace.context.promptEngineering
    return !isBuiltinWorkPrompt(promptEngineering.workPrompt) || !isBuiltinDailyPrompt(promptEngineering.dailyPrompt)
  })
  const promptProfileActive = computed(() => {
    const context = workspaceStore.activeWorkspace.context
    return basePromptCustomized.value || roleCardHasContent.value || context.worldBook.enabled === true
  })
  watch(activePromptProfile, (profile) => {
    chatStore.setPromptProfile(profile)
  }, { immediate: true, deep: true })
  const maxChatOutputTokens = computed(() => {
    const configured = Number(settingsStore.state.llm.default_max_output_tokens || DEFAULT_LLM_MAX_OUTPUT_TOKENS)
    const safeConfigured = Number.isFinite(configured) ? Math.round(configured) : DEFAULT_LLM_MAX_OUTPUT_TOKENS
    return Math.max(256, Math.min(65535, safeConfigured))
  })
  const updateRuntimeChatOption = (field: keyof ChatRuntimeSettingsModel, value: string | number | boolean) => {
    chatStore.setChatOptions({ [field]: value } as Partial<ChatOptions>)
  }

  watch(maxChatOutputTokens, (limit) => {
    if (chatOptions.max_tokens > limit) {
      chatStore.setChatOptions({ max_tokens: limit })
    }
  }, { immediate: true })

  const toggleTtsOutput = (value: string | number | boolean) => {
    chatStore.setTtsEnabled(value === true)
  }

  return {
    chatOptions,
    modelOptions,
    modelsLoading,
    refreshModelOptions,
    runtimeChatOptions,
    generationCapabilities,
    reasoningOptions,
    responseModeOptions,
    pendingAssistantLabel,
    effectiveModelLabel,
    promptProfileActive,
    maxChatOutputTokens,
    updateRuntimeChatOption,
    openPromptPanel,
    toggleTtsOutput,
  }
}
