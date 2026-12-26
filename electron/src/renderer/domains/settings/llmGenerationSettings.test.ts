import { describe, expect, it } from 'vitest'
import { resolveGenerationCapabilities } from '@/../shared/llm-generation-parameters'
import {
  buildRecommendedLlmSettings,
  readLlmGenerationParameter,
  updateLlmGenerationParameter,
} from './llmGenerationSettings'

describe('llm generation settings helpers', () => {
  it('reads bounded values while preserving disabled top-k', () => {
    const capabilities = resolveGenerationCapabilities('claude', 'claude-3-5-sonnet')
    expect(readLlmGenerationParameter({ temperature: 2 }, capabilities, 'temperature')).toBe(1)
    expect(readLlmGenerationParameter({ top_k: 0 }, capabilities, 'top_k')).toBe(0)
  })

  it('only writes finite numeric generation values', () => {
    const form = { temperature: 0 }
    expect(updateLlmGenerationParameter(form, 'temperature', 0.7)).toBe(true)
    expect(form.temperature).toBe(0.7)
    expect(updateLlmGenerationParameter(form, 'temperature', '0.8')).toBe(false)
    expect(form.temperature).toBe(0.7)
  })

  it('builds model-aware recommended settings from capabilities', () => {
    const capabilities = resolveGenerationCapabilities('custom', 'gpt-5.2')
    expect(buildRecommendedLlmSettings(capabilities, 'gpt-5.2')).toMatchObject({
      temperature: 1,
      top_k: 0,
      timeout: 120,
      default_max_output_tokens: 16384,
    })
  })
})
