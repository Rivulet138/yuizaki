import {
  DEFAULT_LLM_CONTEXT_MAX_TOKENS,
  DEFAULT_LLM_FREQUENCY_PENALTY,
  DEFAULT_LLM_MAX_OUTPUT_TOKENS,
  DEFAULT_LLM_MIN_P,
  DEFAULT_LLM_PRESENCE_PENALTY,
  DEFAULT_LLM_REPETITION_PENALTY,
  DEFAULT_LLM_TEMPERATURE,
  DEFAULT_LLM_TIMEOUT_SECONDS,
  DEFAULT_LLM_TOP_K,
  DEFAULT_LLM_TOP_P,
} from '@/../shared/runtime-defaults'
import {
  normalizeGenerationValue,
  type GenerationCapabilities,
  type GenerationParameter,
} from '@/../shared/llm-generation-parameters'
import { isGpt61SolModel } from './llmDiscovery'
import type { LlmProfile } from './llmProfile'

export type LlmGenerationForm = Pick<
  LlmProfile,
  | 'temperature'
  | 'top_p'
  | 'top_k'
  | 'min_p'
  | 'frequency_penalty'
  | 'presence_penalty'
  | 'repetition_penalty'
  | 'timeout'
  | 'context_max_tokens'
  | 'default_max_output_tokens'
>

const GENERATION_PARAMETERS: GenerationParameter[] = [
  'temperature',
  'top_p',
  'top_k',
  'min_p',
  'frequency_penalty',
  'presence_penalty',
  'repetition_penalty',
]

const DEFAULT_GENERATION_VALUES: Record<GenerationParameter, number> = {
  temperature: DEFAULT_LLM_TEMPERATURE,
  top_p: DEFAULT_LLM_TOP_P,
  top_k: DEFAULT_LLM_TOP_K,
  min_p: DEFAULT_LLM_MIN_P,
  frequency_penalty: DEFAULT_LLM_FREQUENCY_PENALTY,
  presence_penalty: DEFAULT_LLM_PRESENCE_PENALTY,
  repetition_penalty: DEFAULT_LLM_REPETITION_PENALTY,
}

export const readLlmGenerationParameter = (
  form: Pick<LlmGenerationForm, GenerationParameter>,
  capabilities: GenerationCapabilities,
  parameter: GenerationParameter,
): number => {
  const value = form[parameter]
  const bounds = capabilities.parameters[parameter]
  return bounds && !(parameter === 'top_k' && value === 0)
    ? normalizeGenerationValue(value, bounds)
    : value
}

export const updateLlmGenerationParameter = (
  form: Pick<LlmGenerationForm, GenerationParameter>,
  parameter: GenerationParameter,
  value: unknown,
): boolean => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  form[parameter] = value
  return true
}

export const buildRecommendedLlmSettings = (
  capabilities: GenerationCapabilities,
  model: string,
): Partial<LlmGenerationForm> => {
  const recommended: Partial<LlmGenerationForm> = {
    timeout: DEFAULT_LLM_TIMEOUT_SECONDS,
    context_max_tokens: isGpt61SolModel(model) ? 500_000 : DEFAULT_LLM_CONTEXT_MAX_TOKENS,
    default_max_output_tokens: isGpt61SolModel(model) ? 16_384 : DEFAULT_LLM_MAX_OUTPUT_TOKENS,
  }

  for (const parameter of GENERATION_PARAMETERS) {
    const bounds = capabilities.parameters[parameter]
    if (bounds) recommended[parameter] = parameter === 'top_k'
      ? 0
      : normalizeGenerationValue(DEFAULT_GENERATION_VALUES[parameter], bounds)
  }

  return recommended
}
