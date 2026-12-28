import type { MCPSnapshot, MCPServerConfigSnapshot, MCPServerStatusSnapshot } from '../../../shared/agent'

export type MCPRow = MCPServerConfigSnapshot & MCPServerStatusSnapshot & {
  name: string
  connected: boolean
  history: NonNullable<MCPServerStatusSnapshot['history']>
  tools: NonNullable<MCPServerStatusSnapshot['tools']>
  resources: NonNullable<MCPServerStatusSnapshot['resources']>
  prompts: NonNullable<MCPServerStatusSnapshot['prompts']>
  tools_count: number
  resources_count: number
  prompts_count: number
}

export const buildMcpRows = (snapshot: MCPSnapshot | null | undefined): MCPRow[] => {
  if (!snapshot) return []
  return Object.entries(snapshot.servers || {})
    .map(([name, server]) => {
      const status = snapshot.status?.[name] || {}
      return {
        ...server,
        ...status,
        name,
        transport: status.transport || server.transport,
        enabled: server.enabled,
        ok: status.ok ?? false,
        connected: Boolean(server.enabled && status.connected),
        history: status.history ?? [],
        tools: status.tools ?? [],
        resources: status.resources ?? [],
        prompts: status.prompts ?? [],
        tools_count: status.tools_count ?? status.tools?.length ?? 0,
        resources_count: status.resources_count ?? status.resources?.length ?? 0,
        prompts_count: status.prompts_count ?? status.prompts?.length ?? 0,
      }
    })
    .sort((left, right) => Number(right.enabled) - Number(left.enabled) || left.name.localeCompare(right.name, 'zh-CN'))
}

export type McpHealthStatus = Partial<Pick<MCPServerStatusSnapshot,
  'enabled' | 'connected' | 'last_error' | 'inventory_error' | 'ok' | 'status_code' | 'message'>>

export const isMcpEnabledDisconnected = (server: McpHealthStatus): boolean => (
  Boolean(server.enabled && !server.connected)
)

export const mcpReportedError = (server: McpHealthStatus): string | undefined => {
  if (!server.enabled) return
  if (server.inventory_error) return server.inventory_error
  if (isMcpEnabledDisconnected(server) && server.last_error) return server.last_error
  if (server.ok === false && (server.status_code ?? 0) >= 400) return String(server.status_code)
  if (isMcpEnabledDisconnected(server) && server.ok === false && server.message) return server.message
}

export const isMcpErrored = (server: McpHealthStatus): boolean => Boolean(mcpReportedError(server))
