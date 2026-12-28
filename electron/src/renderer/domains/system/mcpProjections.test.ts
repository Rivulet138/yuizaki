import { describe, expect, it } from 'vitest'
import type { MCPSnapshot } from '../../../shared/agent'
import { buildMcpRows, isMcpEnabledDisconnected, isMcpErrored } from './mcpProjections'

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
    expect(rows[1]).toMatchObject({ transport: 'streamable-http', enabled: false, connected: false, tools_count: 1 })
  })

  it('returns an empty list for an absent snapshot', () => {
    expect(buildMcpRows(null)).toEqual([])
  })

  it.each([
    ['missing status', {}, true, false],
    ['configured stdio', { ok: true, connected: false, message: 'stdio configured' }, true, false],
    ['connection error', { ok: false, connected: false, last_error: 'timeout' }, true, true],
    ['probe message', { ok: false, connected: false, message: 'missing stdio command' }, true, true],
    ['HTTP failure', { ok: false, connected: false, status_code: 503 }, true, true],
    ['connected inventory error', { ok: true, connected: true, inventory_error: 'timeout' }, false, true],
  ])('distinguishes disconnection and reported errors for %s', (_case, status, disconnected, errored) => {
    const row = { enabled: true, ...status }
    expect(isMcpEnabledDisconnected(row)).toBe(disconnected)
    expect(isMcpErrored(row)).toBe(errored)
  })

  it('uses configuration to exclude disabled servers with stale error or connection state', () => {
    const [, row] = buildMcpRows(snapshot({
      status: { alpha: { enabled: true, ok: false, connected: true, inventory_error: 'stale' } },
    }))
    expect(isMcpEnabledDisconnected(row)).toBe(false)
    expect(isMcpErrored(row)).toBe(false)
  })
})
