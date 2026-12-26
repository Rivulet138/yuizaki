import { describe, expect, it } from 'vitest'
import type { CapabilityDescriptor } from '../../../shared/capability'
import { createCapabilityPresentation } from './capabilityPresentation'

const capability = {
  id: 'read_file',
  name: 'Read File',
  kind: 'builtin-tool',
  riskLevel: 'low',
  requiresApproval: false,
  description: '',
  tags: ['file'],
  contributionCategories: ['local'],
} as CapabilityDescriptor

const presentation = createCapabilityPresentation({
  translate: (key, params) => params?.name ? `${key}:${params.name}` : key,
  descriptionOverrides: () => ({ byId: { read_file: 'Localized read' }, byName: {}, byDescription: {} }),
  riskOptions: () => [{ value: 'low', label: 'Low risk' }],
})

describe('capability presentation', () => {
  it('uses localized overrides and maps risk, owner, and execution labels', () => {
    expect(presentation.displayCapabilityDescription(capability)).toBe('Localized read')
    expect(presentation.riskLabel('low')).toBe('Low risk')
    expect(presentation.ownerLabel('plugin:weather')).toBe('tools.owner.pluginPrefix:weather')
    expect(presentation.executionLabel(capability)).toBe('tools.execution.direct')
    expect(presentation.capabilityTags(capability)).toEqual(['file', 'local'])
  })

  it('summarizes schema fields and formats timeouts', () => {
    expect(presentation.schemaSummary({ properties: { a: {}, b: {}, c: {}, d: {}, e: {} } })).toBe('a, b, c, d +1')
    expect(presentation.schemaPreview()).toBe('{}')
    expect(presentation.formatTimeout(1600)).toBe('2s')
    expect(presentation.formatTimeout()).toBe('tools.timeout.default')
  })
})
