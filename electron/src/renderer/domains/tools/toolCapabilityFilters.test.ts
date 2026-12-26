import { describe, expect, it } from 'vitest'
import type { CapabilityDescriptor } from '../../../shared/capability'
import { countCapabilitiesByKind, filterCapabilityDescriptors, isDirectExecutableCapability } from './toolCapabilityFilters'

const items = [
  { id: 'safe-read', name: 'Read', description: 'read file', kind: 'builtin-tool', type: 'tool', riskLevel: 'low', requiresApproval: false, observability: { trace: true } },
  { id: 'danger-write', name: 'Write', description: 'write file', kind: 'builtin-tool', type: 'tool', riskLevel: 'high', requiresApproval: true, observability: { trace: false } },
] as CapabilityDescriptor[]

describe('tool capability filters', () => {
  it('filters by health, approval and searchable text', () => {
    expect(filterCapabilityDescriptors(items, { health: 'ready', kind: '', risk: '', approval: 'all', query: 'read' }, item => item.description)).toHaveLength(1)
    expect(filterCapabilityDescriptors(items, { health: '', kind: '', risk: '', approval: 'required' }, item => item.description)).toEqual([items[1]])
  })

  it('keeps direct execution policy and kind counts centralized', () => {
    expect(isDirectExecutableCapability(items[0])).toBe(true)
    expect(isDirectExecutableCapability(items[1])).toBe(false)
    expect(countCapabilitiesByKind(items, 'builtin-tool')).toBe(2)
    expect(countCapabilitiesByKind(items, '')).toBe(2)
  })
})
