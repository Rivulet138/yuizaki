import type { MCPSnapshot, MCPServerConfigSnapshot, MCPServerStatusSnapshot } from '../../../shared/agent'

export type MCPRow = MCPServerConfigSnapshot & MCPServerStatusSnapshot & {
  name: string
  connected: boolean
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
        connected: Boolean(status.connected),
        tools_count: status.tools_count ?? 0,
        resources_count: status.resources_count ?? 0,
        prompts_count: status.prompts_count ?? 0,
      }
    })
    .sort((left, right) => Number(right.enabled) - Number(left.enabled) || left.name.localeCompare(right.name, 'zh-CN'))
}

export const isMcpErrored = (server: MCPRow): boolean => (
  Boolean(server.enabled && !server.connected && (server.last_error || server.inventory_error || server.message))
)
