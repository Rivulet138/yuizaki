import { describe, expect, it } from 'vitest'
import type { CapabilityDescriptor } from '../../../shared/capability'
import { buildCapabilitySourceCards } from './toolPanelOverviewProjection'

const translate = (key: string) => key

describe('tool panel overview projections', () => {
  it('builds source cards with counts per capability kind', () => {
    const capabilities = [
      { id: 'a', kind: 'builtin-tool' },
      { id: 'b', kind: 'mcp-tool' },
      { id: 'c', kind: 'mcp-tool' },
    ] as CapabilityDescriptor[]
    expect(buildCapabilitySourceCards(capabilities, translate)).toEqual([
      { kind: '', title: 'tools.source.all', count: 3 },
      { kind: 'builtin-tool', title: 'tools.source.builtin', count: 1 },
      { kind: 'mcp-tool', title: 'tools.source.mcp', count: 2 },
      { kind: 'plugin-tool', title: 'tools.source.plugin', count: 0 },
      { kind: 'skill', title: 'tools.source.skill', count: 0 },
      { kind: 'command', title: 'tools.source.command', count: 0 },
    ])
  })
})
