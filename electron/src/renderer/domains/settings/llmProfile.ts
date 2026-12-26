import { DEFAULT_LLM_CONTEXT_MAX_TOKENS, DEFAULT_LLM_FREQUENCY_PENALTY, DEFAULT_LLM_MAX_OUTPUT_TOKENS, DEFAULT_LLM_MIN_P, DEFAULT_LLM_PRESENCE_PENALTY, DEFAULT_LLM_REPETITION_PENALTY, DEFAULT_LLM_TEMPERATURE, DEFAULT_LLM_TIMEOUT_SECONDS, DEFAULT_LLM_TOP_K, DEFAULT_LLM_TOP_P } from '@/../shared/runtime-defaults'
import { isLocalLlmEndpoint, normalizeOpenAiBaseUrl } from './llmDiscovery'
import { LLM_PROVIDER_BASE_URLS, inferLlmProviderPreset, type LlmProviderPreset } from './llmProviders'

export type LlmProfile = {
  provider: LlmProviderPreset
  base_url: string
  api_key: string
  model: string
  temperature: number
  top_p: number
  top_k: number
  min_p: number
  frequency_penalty: number
  presence_penalty: number
  repetition_penalty: number
  timeout: number
  context_max_tokens: number
  default_max_output_tokens: number
}

export const KEYLESS_LLM_PROVIDERS = new Set<LlmProviderPreset>(['ollama', 'lmstudio'])

export const llmProfileNeedsApiKey = (profile: Pick<LlmProfile, 'provider' | 'base_url'>): boolean => (
  !KEYLESS_LLM_PROVIDERS.has(profile.provider) && !isLocalLlmEndpoint(normalizeOpenAiBaseUrl(profile.base_url))
)

const numberValue = (value: unknown, fallback: number): number => {
  const next = Number(value)
  return Number.isFinite(next) ? next : fallback
}

const stringValue = (value: unknown, fallback = ''): string => typeof value === 'string' ? value : fallback

export const normalizeLlmProviderValue = (value: string | undefined, baseUrl = ''): LlmProviderPreset => {
  const normalized = value?.trim().toLowerCase()
  if (normalized && normalized in LLM_PROVIDER_BASE_URLS) return normalized as LlmProviderPreset
  if (normalized === 'openai') return 'chatgpt'
  if (normalized === 'anthropic') return 'claude'
  if (normalized === 'xai' || normalized === 'x-ai') return 'grok'
  if (normalized === 'dashscope') return 'qwen'
  if (normalized === 'ollama') return 'ollama'
  if (normalized === 'lm-studio' || normalized === 'lm_studio') return 'lmstudio'
  if (normalized === 'azure' || normalized === 'azure-compatible' || normalized === 'openai-compatible') return 'custom'
  return inferLlmProviderPreset(baseUrl)
}

export const defaultLlmProfile = (provider: LlmProviderPreset): LlmProfile => ({
  provider,
  base_url: LLM_PROVIDER_BASE_URLS[provider] || '',
  api_key: '',
  model: '',
  temperature: DEFAULT_LLM_TEMPERATURE,
  top_p: DEFAULT_LLM_TOP_P,
  top_k: DEFAULT_LLM_TOP_K,
  min_p: DEFAULT_LLM_MIN_P,
  frequency_penalty: DEFAULT_LLM_FREQUENCY_PENALTY,
  presence_penalty: DEFAULT_LLM_PRESENCE_PENALTY,
  repetition_penalty: DEFAULT_LLM_REPETITION_PENALTY,
  timeout: DEFAULT_LLM_TIMEOUT_SECONDS,
  context_max_tokens: DEFAULT_LLM_CONTEXT_MAX_TOKENS,
  default_max_output_tokens: DEFAULT_LLM_MAX_OUTPUT_TOKENS,
})

export const sanitizeLlmProfile = (provider: LlmProviderPreset, value?: Partial<LlmProfile> | null): LlmProfile => {
  const defaults = defaultLlmProfile(provider)
  const nextProvider = normalizeLlmProviderValue(stringValue(value?.provider, provider), stringValue(value?.base_url, defaults.base_url))
  const baseUrl = normalizeOpenAiBaseUrl(stringValue(value?.base_url, defaults.base_url || LLM_PROVIDER_BASE_URLS[nextProvider] || ''))
  return {
    provider: nextProvider,
    base_url: baseUrl,
    api_key: KEYLESS_LLM_PROVIDERS.has(nextProvider) ? '' : stringValue(value?.api_key, ''),
    model: stringValue(value?.model, defaults.model),
    temperature: numberValue(value?.temperature, defaults.temperature),
    top_p: numberValue(value?.top_p, defaults.top_p),
    top_k: numberValue(value?.top_k, defaults.top_k),
    min_p: numberValue(value?.min_p, defaults.min_p),
    frequency_penalty: numberValue(value?.frequency_penalty, defaults.frequency_penalty),
    presence_penalty: numberValue(value?.presence_penalty, defaults.presence_penalty),
    repetition_penalty: numberValue(value?.repetition_penalty, defaults.repetition_penalty),
    timeout: numberValue(value?.timeout, defaults.timeout),
    context_max_tokens: numberValue(value?.context_max_tokens, defaults.context_max_tokens),
    default_max_output_tokens: numberValue(value?.default_max_output_tokens, defaults.default_max_output_tokens),
  }
}

export const llmRuntimePatchFromProfile = (profile: LlmProfile): Record<string, unknown> => ({
  provider: profile.provider,
  base_url: profile.base_url,
  api_key: profile.api_key,
  model: profile.model,
  temperature: profile.temperature,
  top_p: profile.top_p,
  top_k: profile.top_k,
  min_p: profile.min_p,
  frequency_penalty: profile.frequency_penalty,
  presence_penalty: profile.presence_penalty,
  repetition_penalty: profile.repetition_penalty,
  timeout: profile.timeout,
  context_max_tokens: profile.context_max_tokens,
  default_max_output_tokens: profile.default_max_output_tokens,
})
