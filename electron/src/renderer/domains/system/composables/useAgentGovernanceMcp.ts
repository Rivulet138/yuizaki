import { computed } from 'vue'
import type { MCPHistoryEntry, MCPInventoryItem, MCPServerConfigSnapshot, MCPServerStatusSnapshot } from '@/../shared/agent'
import type { useSystemDomain } from './useSystemDomain'

export type AgentGovernanceMcpRow = MCPServerConfigSnapshot & MCPServerStatusSnapshot & {
  name: string
  statusText: string
  history: MCPHistoryEntry[]
  tools_count: number
  resources_count: number
  prompts_count: number
  tools: MCPInventoryItem[]
  resources: MCPInventoryItem[]
  prompts: MCPInventoryItem[]
}

export function useAgentGovernanceMcp(mcp: ReturnType<typeof useSystemDomain>['mcp']) {
  const mcpRows = computed<AgentGovernanceMcpRow[]>(() => {
    if (!mcp.value) return []
    return Object.entries(mcp.value.servers).map(([name, server]) => {
      const status = mcp.value?.status?.[name]
      return {
        ...server,
        ...(status || {}),
        name,
        ok: status?.ok ?? false,
        enabled: status?.enabled ?? server.enabled,
        transport: status?.transport || server.transport,
        statusText: status?.message || (status?.ok ? 'ok' : 'offline'),
        history: status?.history || [],
        tools: status?.tools || [],
        resources: status?.resources || [],
        prompts: status?.prompts || [],
        tools_count: status?.tools_count ?? status?.tools?.length ?? 0,
        resources_count: status?.resources_count ?? status?.resources?.length ?? 0,
        prompts_count: status?.prompts_count ?? status?.prompts?.length ?? 0,
      }
    })
  })
  const failingMcpCount = computed(() => mcpRows.value.filter((row) => row.enabled && !row.connected).length)

  return { mcpRows, failingMcpCount }
}
