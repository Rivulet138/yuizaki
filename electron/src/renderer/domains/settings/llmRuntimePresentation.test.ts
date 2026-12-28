import { describe, expect, it } from 'vitest'
import { buildLlmModelSelectOptions, buildLlmRuntimePresentation, getLlmModelStatusLabel } from './llmRuntimePresentation'

const translate = (key: string) => key

describe('LLM runtime presentation', () => {
  it('prioritizes service application state and runtime status', () => {
    expect(buildLlmRuntimePresentation({ applicationHint: 'pending', applicationTag: 'warning', loading: false, error: '', snapshot: null }, translate))
      .toEqual({ label: 'pending', tagType: 'warning' })
    expect(buildLlmRuntimePresentation({ loading: true, error: '', snapshot: null }, translate).label).toBe('settings.llm.runtime.reading')
    expect(buildLlmRuntimePresentation({ loading: false, error: '', snapshot: { available: true } }, translate))
      .toEqual({ label: 'settings.llm.runtime.unverified', tagType: 'info' })
    expect(buildLlmRuntimePresentation({ loading: false, error: '', snapshot: { available: true, last_preconnect_ok: true } }, translate).tagType).toBe('success')
    expect(buildLlmRuntimePresentation({ loading: false, error: '', snapshot: { available: true, last_preconnect_ok: false } }, translate).tagType).toBe('danger')
  })

  it('projects model status and preserves an undiscovered current model', () => {
    expect(getLlmModelStatusLabel({ loading: true, error: 'failure', status: '' }, translate)).toBe('settings.llm.modelsReading')
    expect(getLlmModelStatusLabel({ loading: false, error: 'provider HTTP 503', status: '' }, translate)).toBe('settings.llm.modelsFailed')
    expect(getLlmModelStatusLabel({ loading: false, error: '', status: 'ready' }, translate)).toBe('ready')
    expect(buildLlmModelSelectOptions('  custom-model  ', ['known-model'])).toEqual(['custom-model', 'known-model'])
    expect(buildLlmModelSelectOptions('', ['known-model'])).toEqual(['known-model'])
  })
})
