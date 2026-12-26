import type { CapabilityKind, CapabilityDescriptor } from '../../../shared/capability'

export type CapabilitySourceCard = { kind: CapabilityKind | ''; title: string; count: number }
export type ToolHealthAction = 'ready' | 'approval' | 'mcp-error' | 'plugin-error' | 'trace'
export type ToolHealthItem = {
  key: ToolHealthAction
  label: string
  value: number
  detail: string
  tone: 'blue' | 'amber' | 'rose' | 'emerald'
}

type Translate = (key: string) => string

export const buildCapabilitySourceCards = (
  capabilities: CapabilityDescriptor[],
  translate: Translate,
): CapabilitySourceCard[] => {
  const kinds: Array<{ kind: CapabilityKind; key: string }> = [
    { kind: 'builtin-tool', key: 'builtin' },
    { kind: 'mcp-tool', key: 'mcp' },
    { kind: 'plugin-tool', key: 'plugin' },
    { kind: 'skill', key: 'skill' },
    { kind: 'command', key: 'command' },
  ]
  return [
    { kind: '', title: translate('tools.source.all'), count: capabilities.length },
    ...kinds.map(({ kind, key }) => ({
      kind,
      title: translate(`tools.source.${key}`),
      count: capabilities.filter(item => item.kind === kind).length,
    })),
  ]
}

export const buildToolHealthItems = (
  counts: { ready: number; approval: number; mcpError: number; pluginError: number; trace: number },
  translate: Translate,
): ToolHealthItem[] => [
  { key: 'ready', label: translate('tools.health.ready'), value: counts.ready, detail: translate('tools.health.readyDetail'), tone: 'emerald' },
  { key: 'approval', label: translate('tools.health.approval'), value: counts.approval, detail: translate('tools.health.approvalDetail'), tone: 'amber' },
  { key: 'mcp-error', label: translate('tools.health.mcpError'), value: counts.mcpError, detail: translate('tools.health.mcpErrorDetail'), tone: counts.mcpError ? 'rose' : 'emerald' },
  { key: 'plugin-error', label: translate('tools.health.pluginError'), value: counts.pluginError, detail: translate('tools.health.pluginErrorDetail'), tone: counts.pluginError ? 'rose' : 'emerald' },
  { key: 'trace', label: translate('tools.health.trace'), value: counts.trace, detail: translate('tools.health.traceDetail'), tone: 'blue' },
]
