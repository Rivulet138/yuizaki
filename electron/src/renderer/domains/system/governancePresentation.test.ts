import { describe, expect, it } from 'vitest'
import { governancePanelMessages } from '@/i18n/governancePanelMessages'
import { createGovernancePresentation } from './governancePresentation'

const translate = (key: string) => key

const presentation = createGovernancePresentation(translate)

describe('governance presentation', () => {
  it('labels recorded permission decisions and risk without guessing unknown values', () => {
    expect(presentation.decisionLabel('remembered_deny')).toBe('governance.decision.rememberedDeny')
    expect(presentation.decisionLabel('future_rule')).toBe('governance.decision.unknown')
    expect(presentation.riskLabel('high')).toBe('governance.riskLevel.high')
    expect(presentation.riskLabel('future_risk')).toBe('governance.riskUnknown')
  })
  it('maps connector states and keeps unknown delivery values visible', () => {
    expect(presentation.connectorStateLabel('running')).toBe('governance.state.running')
    expect(presentation.connectorDeliveryStatusLabel('provider_state')).toBe('provider_state')
  })

  it('localizes known connector kinds and permission scope types while preserving unknown values', () => {
    expect(presentation.connectorKindLabel('external_message')).toBe('governance.connectorKind.externalMessage')
    expect(presentation.connectorKindLabel('new_adapter')).toBe('new_adapter')
    expect(presentation.connectorPermissionScopeLabel('connector:telegram')).toBe('governance.permissionScope.connector: telegram')
    expect(presentation.connectorPermissionScopeLabel('plugin:sample')).toBe('governance.permissionScope.plugin: sample')
    expect(presentation.connectorPermissionScopeLabel('future:scope')).toBe('future:scope')
    expect(presentation.connectorPermissionScopeLabel('legacy-scope')).toBe('legacy-scope')
  })

  it('provides connector labels in all supported locales', () => {
    for (const locale of ['zh-CN', 'en-US', 'ja-JP'] as const) {
      expect(governancePanelMessages[locale]['governance.connectorKind.externalMessage']).not.toBe('')
      expect(governancePanelMessages[locale]['governance.permissionScope.connector']).not.toBe('')
      expect(governancePanelMessages[locale]['governance.technicalDetails']).not.toBe('')
    }
  })

  it('shows disconnection separately from error severity', () => {
    expect(presentation.mcpRowStatusLabel({ enabled: false, connected: false, transport: 'http', base_url: 'https://example.test' })).toBe('governance.mcpRow.disabled')
    const disconnected = { enabled: true, connected: false, transport: 'stdio', base_url: '' }
    expect(presentation.mcpRowTagType(disconnected)).toBe('warning')
    expect(presentation.mcpRowTagType({ ...disconnected, inventory_error: 'timeout' })).toBe('danger')
    expect(presentation.mcpRowStatusLabel({ ...disconnected, inventory_error: 'timeout' })).toBe('governance.mcpRow.offline')
    expect(presentation.mcpEndpointLabel({ enabled: true, connected: true, transport: 'stdio', command: 'node', args: ['server.js'], base_url: '' })).toBe('node server.js')
  })

  it('reverses MCP history without mutating the source array', () => {
    const history = [{ status: 'started' }, { status: 'closed' }] as never[]
    expect(presentation.recentMcpHistory(history).map((item) => item.status)).toEqual(['closed', 'started'])
    expect(history.map((item) => item.status)).toEqual(['started', 'closed'])
  })
})
