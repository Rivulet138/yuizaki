import { describe, expect, it } from 'vitest'
import { defaultLlmProfile, llmProfileNeedsApiKey, llmRuntimePatchFromProfile, normalizeLlmProviderValue, sanitizeLlmProfile } from './llmProfile'

describe('llm profile helpers', () => {
  it('recognizes local and keyless providers without requiring credentials', () => {
    expect(llmProfileNeedsApiKey({ provider: 'ollama', base_url: 'http://localhost:11434/v1' })).toBe(false)
    expect(llmProfileNeedsApiKey({ provider: 'custom', base_url: 'http://localhost:11434/v1' })).toBe(false)
    expect(llmProfileNeedsApiKey({ provider: 'custom', base_url: 'https://api.example.com/v1' })).toBe(true)
  })

  it('normalizes provider aliases and local keyless profiles', () => {
    expect(normalizeLlmProviderValue('openai')).toBe('chatgpt')
    expect(normalizeLlmProviderValue(undefined, 'http://localhost:11434/v1')).toBe('ollama')
    expect(sanitizeLlmProfile('ollama', { api_key: 'should-clear', base_url: 'http://localhost:11434/v1/' })).toMatchObject({
      provider: 'ollama',
      base_url: 'http://localhost:11434/v1',
      api_key: '',
    })
  })

  it('fills missing values and creates a runtime patch without extra fields', () => {
    const profile = sanitizeLlmProfile('custom', { model: 'demo', timeout: 'bad' as unknown as number })
    expect(profile.model).toBe('demo')
    expect(profile.timeout).toBe(defaultLlmProfile('custom').timeout)
    expect(Object.keys(llmRuntimePatchFromProfile(profile))).toEqual([
      'provider', 'base_url', 'api_key', 'model', 'temperature', 'top_p', 'top_k', 'min_p',
      'frequency_penalty', 'presence_penalty', 'repetition_penalty', 'timeout',
      'context_max_tokens', 'default_max_output_tokens',
    ])
  })
})
