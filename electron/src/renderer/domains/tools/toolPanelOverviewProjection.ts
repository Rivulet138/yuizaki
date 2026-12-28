import type { CapabilityKind, CapabilityDescriptor } from '../../../shared/capability'

export type CapabilitySourceCard = { kind: CapabilityKind | ''; title: string; count: number }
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
