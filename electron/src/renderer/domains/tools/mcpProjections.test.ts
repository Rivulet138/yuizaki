import { describe, expect, it } from 'vitest'
import type { MCPSnapshot } from '../../../shared/agent'
import { buildMcpRows, isMcpErrored } from './mcpProjections'

const snapshot = (overrides: Partial<MCPSnapshot> = {}): MCPSnapshot => ({
  servers: {
    zeta: { name: 'zeta', base_url: 'http://zeta', transport: 'sse', enabled: true },
    alpha: { name: 'alpha', base_url: 'http://alpha', transport: 'streamable-http', enabled: false },
  },
  status: {
    zeta: { enabled: true, ok: false, connected: false, last_error: 'offline', tools_count: 2 },
    alpha: { enabled: false, ok: true, connected: true, tools_count: 1 },
  },
  ...overrides,
})

describe('mcp projections', () => {
  it('sorts enabled servers first and merges status counts', () => {
    const rows = buildMcpRows(snapshot())
    expect(rows.map(row => row.name)).toEqual(['zeta', 'alpha'])
    expect(rows[0]).toMatchObject({ transport: 'sse', connected: false, tools_count: 2 })
    expect(rows[1]).toMatchObject({ transport: 'streamable-http', connected: true, tools_count: 1 })
  })

  it('returns an empty list for an absent snapshot', () => {
    expect(buildMcpRows(null)).toEqual([])
  })

  it('marks enabled disconnected servers with actionable errors', () => {
    const [row] = buildMcpRows(snapshot())
    expect(isMcpErrored(row)).toBe(true)
    expect(isMcpErrored({ ...row, last_error: null })).toBe(false)
  })
})
