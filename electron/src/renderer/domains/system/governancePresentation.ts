import type {
  ConnectorProbeSnapshot,
  ConnectorState,
  ConnectorStatus,
  MCPHistoryEntry,
  MCPInventoryItem,
  PermissionAuditRecord,
} from '@/../shared/agent'
import { isMcpErrored, type McpHealthStatus } from './mcpProjections'

type Translator = (key: string, params?: Record<string, string | number | boolean | null | undefined>) => string

type McpPresentationRow = McpHealthStatus & {
  transport: string
  command?: string | null
  args?: string[] | null
  base_url: string
}

export function createGovernancePresentation(t: Translator) {
  const connectorStateLabel = (state: ConnectorState) => {
    const labels: Record<ConnectorState, string> = {
      running: t('governance.state.running'),
      disabled: t('governance.state.disabled'),
      failure: t('governance.state.failure'),
      uninstalled: t('governance.state.uninstalled'),
    }
    return labels[state]
  }

  const connectorKindLabel = (kind: string) => {
    const labels: Record<string, string> = {
      external_message: t('governance.connectorKind.externalMessage'),
      game_adapter: t('governance.connectorKind.gameAdapter'),
      mcp: t('governance.connectorKind.mcp'),
      agent_plugin: t('governance.connectorKind.agentPlugin'),
    }
    return labels[kind] || kind
  }

  const connectorPermissionScopeLabel = (scope: string) => {
    const separator = scope.indexOf(':')
    if (separator < 0) return scope
    const scopeType = scope.slice(0, separator)
    const labels: Record<string, string> = {
      connector: t('governance.permissionScope.connector'),
      mcp: t('governance.permissionScope.mcp'),
      plugin: t('governance.permissionScope.plugin'),
    }
    const label = labels[scopeType]
    return label ? `${label}: ${scope.slice(separator + 1)}` : scope
  }

  const connectorReadinessLabel = (readiness: ConnectorStatus['readiness']) => {
    if (!readiness) return t('governance.notProvided')
    if (readiness.status === 'ready_for_staging') return readiness.requiresPublicHttps ? t('governance.readiness.publicHttps') : t('governance.readiness.bridgeReachable')
    if (readiness.status === 'not_qualified') return readiness.reasons[0]?.detail || t('governance.readiness.notQualified')
    return readiness.status
  }

  const connectorDisplayName = (connectorId: 'telegram' | 'discord' | 'qq' | 'wechat') => ({
    telegram: 'Telegram',
    discord: 'Discord',
    qq: t('governance.connectorName.qq'),
    wechat: t('governance.connectorName.wechat'),
  })[connectorId]

  const connectorTagType = (state: ConnectorState): 'success' | 'info' | 'warning' | 'danger' => {
    if (state === 'running') return 'success'
    if (state === 'failure') return 'danger'
    if (state === 'disabled') return 'info'
    return 'warning'
  }

  const formatRecoveryTime = (timestamp: number | null | undefined) => {
    if (!timestamp || !Number.isFinite(timestamp)) return t('governance.notScanned')
    return new Date(timestamp * 1000).toLocaleString()
  }

  const connectorDeliveryStatusLabel = (status: string) => ({
    delivered: t('governance.delivery.delivered'),
    processing: t('governance.delivery.processing'),
    sending: t('governance.delivery.sending'),
    failed: t('governance.delivery.failed'),
    unknown_effect: t('governance.delivery.unknownEffect'),
  }[status] || status)

  const connectorProbeStatusLabel = (snapshot: ConnectorProbeSnapshot) => {
    if (snapshot.status === 'reachable') return t('governance.probe.reachable')
    if (snapshot.status === 'signature_ready') return t('governance.probe.signatureReady')
    if (snapshot.status === 'bridge_reachable') return t('governance.probe.bridgeReachable')
    if (snapshot.status === 'provider_rejected') return t('governance.probe.providerRejected')
    if (snapshot.status === 'unreachable') return t('governance.probe.unreachable')
    return snapshot.status
  }

  const connectorProbeTagType = (snapshot: ConnectorProbeSnapshot): 'success' | 'info' | 'warning' | 'danger' => {
    if (snapshot.ok) return 'success'
    if (snapshot.status === 'signature_ready') return 'info'
    if (snapshot.status === 'provider_rejected') return 'warning'
    return 'danger'
  }

  const recentMcpHistory = (history: MCPHistoryEntry[]) => [...history].reverse()
  const formatMcpTimestamp = (timestamp: string) => timestamp.replace('T', ' ').slice(0, 19)

  const mcpHistoryTagType = (status: string): 'success' | 'warning' | 'danger' | 'info' | 'primary' => {
    if (status === 'ok' || status === 'enabled') return 'success'
    if (status === 'started' || status === 'pending' || status === 'closing') return 'warning'
    if (status === 'error' || status === 'failed') return 'danger'
    if (status === 'disabled' || status === 'closed' || status === 'removed') return 'info'
    return 'primary'
  }

  const mcpHistoryStatusLabel = (status: string) => {
    const labels: Record<string, string> = {
      ok: t('governance.history.ok'),
      enabled: t('governance.history.enabled'),
      started: t('governance.history.started'),
      pending: t('governance.history.pending'),
      closing: t('governance.history.closing'),
      error: t('governance.history.error'),
      failed: t('governance.history.failed'),
      disabled: t('governance.history.disabled'),
      closed: t('governance.history.closed'),
      removed: t('governance.history.removed'),
    }
    return labels[status] || status
  }

  const formatInventoryNames = (items?: MCPInventoryItem[] | null) => {
    if (!items?.length) return t('governance.inventoryEmpty')
    return items.map((item) => item.description ? `${item.name}: ${item.description}` : item.name).join('\n')
  }

  const transportLabel = (transport: string) => {
    const labels: Record<string, string> = { http: 'HTTP', sse: 'SSE', stdio: 'STDIO', streamable_http: 'Streamable HTTP' }
    return labels[transport] || transport.toUpperCase()
  }

  const presetCategoryLabel = (category: string) => {
    const labels: Record<string, string> = {
      companion: t('governance.preset.companion'),
      daily: t('governance.preset.daily'),
      diagnostics: t('governance.preset.diagnostics'),
      browser: t('governance.preset.browser'),
      research: t('governance.preset.research'),
      web: t('governance.preset.web'),
      docs: t('governance.preset.docs'),
      code: t('governance.preset.code'),
    }
    return labels[category] || category
  }

  const serverTone = (row: McpPresentationRow) => {
    if (!row.enabled) return 'muted'
    if (row.connected) return 'healthy'
    return 'broken'
  }

  const mcpRowTagType = (row: McpPresentationRow): 'success' | 'warning' | 'danger' | 'info' => {
    if (!row.enabled) return 'info'
    if (row.connected) return 'success'
    return isMcpErrored(row) ? 'danger' : 'warning'
  }

  const mcpRowStatusLabel = (row: McpPresentationRow) => {
    if (!row.enabled) return t('governance.mcpRow.disabled')
    if (row.connected) return t('governance.mcpRow.connected')
    return t('governance.mcpRow.offline')
  }

  const mcpEndpointLabel = (row: McpPresentationRow) => row.transport === 'stdio'
    ? `${row.command || 'stdio'} ${(row.args || []).join(' ')}`.trim()
    : row.base_url

  const riskLabel = (risk?: string | null) => {
    switch (risk) {
      case 'safe':
      case 'low':
      case 'medium':
      case 'high':
      case 'critical':
        return t(`governance.riskLevel.${risk}`)
      default:
        return t('governance.riskUnknown')
    }
  }

  const decisionLabel = (decision: string) => {
    const labels: Record<string, string> = {
      approved: t('governance.decision.approved'),
      allowed: t('governance.decision.approved'),
      denied: t('governance.decision.denied'),
      auto_allow: t('governance.decision.autoAllow'),
      remembered_allow: t('governance.decision.rememberedAllow'),
      remembered_deny: t('governance.decision.rememberedDeny'),
      remembered: t('governance.decision.remembered'),
      revoked: t('governance.decision.revoked'),
      cleared: t('governance.decision.cleared'),
    }
    return Object.hasOwn(labels, decision) ? labels[decision] : t('governance.decision.unknown')
  }

  const permissionAuditTitle = (item: Pick<PermissionAuditRecord, 'capability_id' | 'tool_name' | 'capability_kind'>) => item.capability_id || item.tool_name || item.capability_kind || t('governance.unnamedCapability')

  return {
    connectorStateLabel,
    connectorKindLabel,
    connectorPermissionScopeLabel,
    connectorReadinessLabel,
    connectorDisplayName,
    connectorTagType,
    formatRecoveryTime,
    connectorDeliveryStatusLabel,
    connectorProbeStatusLabel,
    connectorProbeTagType,
    recentMcpHistory,
    formatMcpTimestamp,
    mcpHistoryTagType,
    mcpHistoryStatusLabel,
    formatInventoryNames,
    transportLabel,
    presetCategoryLabel,
    serverTone,
    mcpRowTagType,
    mcpRowStatusLabel,
    mcpEndpointLabel,
    riskLabel,
    decisionLabel,
    permissionAuditTitle,
  }
}
