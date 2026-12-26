import { describe, expect, it } from 'vitest'
import { createGovernancePresentation } from './governancePresentation'

const translate = (key: string) => key

const presentation = createGovernancePresentation(translate)

describe('governance presentation', () => {
  it('maps connector states and keeps unknown delivery values visible', () => {
    expect(presentation.connectorStateLabel('running')).toBe('governance.state.running')
    expect(presentation.connectorDeliveryStatusLabel('provider_state')).toBe('provider_state')
  })

  it('labels MCP rows according to enabled, connected, and inventory state', () => {
    expect(presentation.mcpRowStatusLabel({ enabled: false, connected: false, transport: 'http', base_url: 'https://example.test' })).toBe('governance.mcpRow.disabled')
    expect(presentation.mcpRowTagType({ enabled: true, connected: false, inventory_error: 'timeout', transport: 'http', base_url: '' })).toBe('warning')
    expect(presentation.mcpEndpointLabel({ enabled: true, connected: true, transport: 'stdio', command: 'node', args: ['server.js'], base_url: '' })).toBe('node server.js')
  })

  it('reverses MCP history without mutating the source array', () => {
    const history = [{ status: 'started' }, { status: 'closed' }] as never[]
    expect(presentation.recentMcpHistory(history).map((item) => item.status)).toEqual(['closed', 'started'])
    expect(history.map((item) => item.status)).toEqual(['started', 'closed'])
  })
})
