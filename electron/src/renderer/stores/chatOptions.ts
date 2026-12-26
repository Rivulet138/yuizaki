import {
  DEFAULT_LLM_MAX_OUTPUT_TOKENS,
  DEFAULT_LLM_TEMPERATURE,
  DEFAULT_LLM_TOP_P,
  DEFAULT_LLM_TOP_K,
  DEFAULT_LLM_MIN_P,
  DEFAULT_LLM_FREQUENCY_PENALTY,
  DEFAULT_LLM_PRESENCE_PENALTY,
  DEFAULT_LLM_REPETITION_PENALTY,
} from '../../shared/runtime-defaults'
import type { ChatOptions, ChatPromptMode, ChatPromptProfile } from '../../shared/types'

const CHAT_OPTIONS_STORAGE_KEY = 'yuizaki.chat.options'
const CHAT_OPTIONS_STORAGE_VERSION_KEY = 'yuizaki.chat.options.version'
const CHAT_OPTIONS_STORAGE_VERSION = '9'
const CHAT_OPTIONS_MAX_OUTPUT_TOKENS = 128000

export const DEFAULT_CHAT_OPTIONS: Required<Pick<ChatOptions, 'temperature' | 'top_p' | 'top_k' | 'min_p' | 'frequency_penalty' | 'presence_penalty' | 'repetition_penalty' | 'max_tokens' | 'reasoning_effort' | 'response_mode' | 'voice_mode' | 'vad_eagerness' | 'audio_input_device_id' | 'mcp_enabled' | 'web_search_enabled' | 'tts_enabled' | 'pet_link_enabled' | 'translation_target' | 'prompt_mode'>> & Pick<ChatOptions, 'model'> = {
  model: '',
  temperature: DEFAULT_LLM_TEMPERATURE,
  top_p: DEFAULT_LLM_TOP_P,
  top_k: DEFAULT_LLM_TOP_K,
  min_p: DEFAULT_LLM_MIN_P,
  frequency_penalty: DEFAULT_LLM_FREQUENCY_PENALTY,
  presence_penalty: DEFAULT_LLM_PRESENCE_PENALTY,
  repetition_penalty: DEFAULT_LLM_REPETITION_PENALTY,
  max_tokens: DEFAULT_LLM_MAX_OUTPUT_TOKENS,
  reasoning_effort: 'medium',
  response_mode: 'balanced',
  voice_mode: 'push-to-talk',
  vad_eagerness: 'auto',
  audio_input_device_id: '',
  mcp_enabled: true,
  web_search_enabled: false,
  tts_enabled: false,
  pet_link_enabled: true,
  translation_target: 'zh-CN',
  prompt_mode: 'auto',
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const readNumber = (value: unknown, key: string): number | undefined => {
  if (!isRecord(value)) return undefined
  const field = value[key]
  if (typeof field === 'number' && Number.isFinite(field)) return field
  if (typeof field === 'string' && field.trim()) {
    const parsed = Number(field)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

const clampNumber = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value))

const normalizePromptMode = (value: unknown): ChatPromptMode =>
  value === 'work' || value === 'daily' || value === 'auto' ? value : DEFAULT_CHAT_OPTIONS.prompt_mode

export const normalizePromptProfile = (value: unknown): ChatPromptProfile | undefined => {
  if (!isRecord(value)) return undefined
  const promptEngineering = isRecord(value.promptEngineering)
    ? {
        workPrompt: typeof value.promptEngineering.workPrompt === 'string' ? value.promptEngineering.workPrompt : undefined,
        dailyPrompt: typeof value.promptEngineering.dailyPrompt === 'string' ? value.promptEngineering.dailyPrompt : undefined,
      }
    : undefined
  const roleCard = isRecord(value.roleCard)
    ? {
        enabled: typeof value.roleCard.enabled === 'boolean' ? value.roleCard.enabled : undefined,
        name: typeof value.roleCard.name === 'string' ? value.roleCard.name : undefined,
        description: typeof value.roleCard.description === 'string' ? value.roleCard.description : undefined,
        personality: typeof value.roleCard.personality === 'string' ? value.roleCard.personality : undefined,
        scenario: typeof value.roleCard.scenario === 'string' ? value.roleCard.scenario : undefined,
        instructions: typeof value.roleCard.instructions === 'string' ? value.roleCard.instructions : undefined,
        firstMessage: typeof value.roleCard.firstMessage === 'string' ? value.roleCard.firstMessage : undefined,
        exampleDialogue: typeof value.roleCard.exampleDialogue === 'string' ? value.roleCard.exampleDialogue : undefined,
        alternateGreetings: Array.isArray(value.roleCard.alternateGreetings)
          ? value.roleCard.alternateGreetings.filter((item): item is string => typeof item === 'string')
          : undefined,
        greetingIndex: typeof value.roleCard.greetingIndex === 'number' && Number.isInteger(value.roleCard.greetingIndex)
          ? value.roleCard.greetingIndex : undefined,
      }
    : undefined
  const worldBook = isRecord(value.worldBook)
    ? {
        enabled: typeof value.worldBook.enabled === 'boolean' ? value.worldBook.enabled : undefined,
        scanDepth: readNumber(value.worldBook, 'scanDepth'),
        maxEntries: readNumber(value.worldBook, 'maxEntries'),
        budgetTokens: readNumber(value.worldBook, 'budgetTokens'),
        entries: Array.isArray(value.worldBook.entries)
          ? value.worldBook.entries
              .filter(isRecord)
              .map((entry) => ({
                id: typeof entry.id === 'string' ? entry.id : undefined,
                title: typeof entry.title === 'string' ? entry.title : undefined,
                keys: Array.isArray(entry.keys) ? entry.keys.map(String).filter(Boolean) : undefined,
                secondaryKeys: Array.isArray(entry.secondaryKeys) ? entry.secondaryKeys.map(String).filter(Boolean) : undefined,
                content: typeof entry.content === 'string' ? entry.content : undefined,
                enabled: typeof entry.enabled === 'boolean' ? entry.enabled : undefined,
                priority: readNumber(entry, 'priority'),
                insertionOrder: readNumber(entry, 'insertionOrder'),
                constant: typeof entry.constant === 'boolean' ? entry.constant : undefined,
                selective: typeof entry.selective === 'boolean' ? entry.selective : undefined,
                caseSensitive: typeof entry.caseSensitive === 'boolean' ? entry.caseSensitive : undefined,
                matchWholeWords: typeof entry.matchWholeWords === 'boolean' ? entry.matchWholeWords : undefined,
                probability: readNumber(entry, 'probability'),
              }))
          : undefined,
      }
    : undefined

  const profile: ChatPromptProfile = {
    mode: normalizePromptMode(value.mode),
  }
  if (promptEngineering) profile.promptEngineering = promptEngineering
  if (roleCard) profile.roleCard = roleCard
  if (worldBook) profile.worldBook = worldBook
  return profile
}

export const normalizeChatOptions = (value: unknown): ChatOptions => {
  const source = isRecord(value) ? value : {}
  const model = typeof source.model === 'string' ? source.model.trim() : ''
  const reasoningEffort = typeof source.reasoning_effort === 'string' ? source.reasoning_effort : DEFAULT_CHAT_OPTIONS.reasoning_effort
  const translationTarget = typeof source.translation_target === 'string' ? source.translation_target : DEFAULT_CHAT_OPTIONS.translation_target
  const promptProfile = normalizePromptProfile(source.prompt_profile)
  return {
    model,
    temperature: clampNumber(readNumber(source, 'temperature') ?? DEFAULT_CHAT_OPTIONS.temperature, 0, 2),
    top_p: clampNumber(readNumber(source, 'top_p') ?? DEFAULT_CHAT_OPTIONS.top_p, 0, 1),
    top_k: Math.max(0, Math.round(readNumber(source, 'top_k') ?? DEFAULT_CHAT_OPTIONS.top_k)),
    min_p: clampNumber(readNumber(source, 'min_p') ?? DEFAULT_CHAT_OPTIONS.min_p, 0, 1),
    frequency_penalty: clampNumber(readNumber(source, 'frequency_penalty') ?? DEFAULT_CHAT_OPTIONS.frequency_penalty, -2, 2),
    presence_penalty: clampNumber(readNumber(source, 'presence_penalty') ?? DEFAULT_CHAT_OPTIONS.presence_penalty, -2, 2),
    repetition_penalty: clampNumber(readNumber(source, 'repetition_penalty') ?? DEFAULT_CHAT_OPTIONS.repetition_penalty, 0, 2),
    max_tokens: Math.max(128, Math.min(CHAT_OPTIONS_MAX_OUTPUT_TOKENS, Math.round(readNumber(source, 'max_tokens') ?? DEFAULT_CHAT_OPTIONS.max_tokens))),
    reasoning_effort: ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto'].includes(reasoningEffort)
      ? reasoningEffort as ChatOptions['reasoning_effort']
      : DEFAULT_CHAT_OPTIONS.reasoning_effort,
    response_mode: ['instant', 'balanced', 'deep'].includes(String(source.response_mode || ''))
      ? source.response_mode as ChatOptions['response_mode']
      : DEFAULT_CHAT_OPTIONS.response_mode,
    voice_mode: source.voice_mode === 'continuous' ? 'continuous' : DEFAULT_CHAT_OPTIONS.voice_mode,
    vad_eagerness: ['low', 'medium', 'high', 'auto'].includes(String(source.vad_eagerness || ''))
      ? source.vad_eagerness as ChatOptions['vad_eagerness']
      : DEFAULT_CHAT_OPTIONS.vad_eagerness,
    audio_input_device_id: typeof source.audio_input_device_id === 'string'
      ? source.audio_input_device_id.trim().slice(0, 512)
      : DEFAULT_CHAT_OPTIONS.audio_input_device_id,
    mcp_enabled: typeof source.mcp_enabled === 'boolean' ? source.mcp_enabled : DEFAULT_CHAT_OPTIONS.mcp_enabled,
    web_search_enabled: typeof source.web_search_enabled === 'boolean' ? source.web_search_enabled : DEFAULT_CHAT_OPTIONS.web_search_enabled,
    tts_enabled: typeof source.tts_enabled === 'boolean' ? source.tts_enabled : DEFAULT_CHAT_OPTIONS.tts_enabled,
    pet_link_enabled: typeof source.pet_link_enabled === 'boolean' ? source.pet_link_enabled : DEFAULT_CHAT_OPTIONS.pet_link_enabled,
    translation_target: translationTarget || DEFAULT_CHAT_OPTIONS.translation_target,
    prompt_mode: normalizePromptMode(source.prompt_mode),
    ...(promptProfile ? { prompt_profile: promptProfile } : {}),
  }
}

export const loadChatOptions = (): ChatOptions => {
  if (typeof window === 'undefined') return { ...DEFAULT_CHAT_OPTIONS }
  try {
    const raw = window.localStorage.getItem(CHAT_OPTIONS_STORAGE_KEY)
    const normalized = normalizeChatOptions(raw ? JSON.parse(raw) : null)
    const version = window.localStorage.getItem(CHAT_OPTIONS_STORAGE_VERSION_KEY)
    if (version !== CHAT_OPTIONS_STORAGE_VERSION) {
      const migrated = normalizeChatOptions({
        ...normalized,
        temperature: normalized.temperature === 1.2 ? DEFAULT_CHAT_OPTIONS.temperature : normalized.temperature,
        top_p: normalized.top_p === 0.9 ? DEFAULT_CHAT_OPTIONS.top_p : normalized.top_p,
        top_k: normalized.top_k === 500 ? DEFAULT_CHAT_OPTIONS.top_k : normalized.top_k,
        frequency_penalty: normalized.frequency_penalty === 0.2 ? DEFAULT_CHAT_OPTIONS.frequency_penalty : normalized.frequency_penalty,
        max_tokens: normalized.max_tokens === 8192 ? DEFAULT_CHAT_OPTIONS.max_tokens : normalized.max_tokens,
        reasoning_effort: normalized.reasoning_effort === 'default' ? DEFAULT_CHAT_OPTIONS.reasoning_effort : normalized.reasoning_effort,
        ...(version === '4' || version === '5' || version === '6' ? {} : { web_search_enabled: false }),
      })
      persistChatOptions(migrated)
      return migrated
    }
    return normalized
  } catch {
    return { ...DEFAULT_CHAT_OPTIONS }
  }
}

export const persistChatOptions = (options: ChatOptions) => {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(CHAT_OPTIONS_STORAGE_KEY, JSON.stringify(normalizeChatOptions(options)))
  window.localStorage.setItem(CHAT_OPTIONS_STORAGE_VERSION_KEY, CHAT_OPTIONS_STORAGE_VERSION)
}

