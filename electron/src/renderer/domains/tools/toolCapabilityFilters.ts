import type { CapabilityDescriptor, CapabilityKind } from '../../../shared/capability'

type CapabilityKindFilter = CapabilityKind | ''
type CapabilityRiskFilter = CapabilityDescriptor['riskLevel'] | ''
type ApprovalFilter = 'all' | 'required' | 'free'
type CapabilityHealthFilter = 'ready' | 'trace' | ''

type CapabilityFilterOptions = {
  health: CapabilityHealthFilter
  kind: CapabilityKindFilter
  risk: CapabilityRiskFilter
  approval: ApprovalFilter
  query?: string
}

export const capabilitySearchText = (
  item: CapabilityDescriptor,
  displayDescription: (item: CapabilityDescriptor) => string,
): string => [
  item.id,
  item.name,
  displayDescription(item),
  item.type,
  item.kind,
  item.source,
  item.owner,
  item.riskLevel,
  ...(item.tags || []),
  ...(item.contributionCategories || []),
  ...(item.scopes || []),
  ...(item.memoryHooks || []),
].filter(Boolean).join(' ').toLowerCase()

export const isDirectExecutableCapability = (item: CapabilityDescriptor): boolean => (
  !item.requiresApproval && (
    ['safe', 'low'].includes(item.riskLevel)
    || ['mcp-tool', 'plugin-tool'].includes(item.kind)
  )
)

export const filterCapabilityDescriptors = (
  items: CapabilityDescriptor[],
  filters: CapabilityFilterOptions,
  displayDescription: (item: CapabilityDescriptor) => string,
): CapabilityDescriptor[] => {
  const query = filters.query?.trim().toLowerCase() || ''
  return items.filter((item) => {
    if (filters.health === 'ready' && !isDirectExecutableCapability(item)) return false
    if (filters.health === 'trace' && !item.observability?.trace) return false
    if (filters.kind && item.kind !== filters.kind) return false
    if (filters.risk && item.riskLevel !== filters.risk) return false
    if (filters.approval === 'required' && !item.requiresApproval) return false
    if (filters.approval === 'free' && item.requiresApproval) return false
    return !query || capabilitySearchText(item, displayDescription).includes(query)
  })
}

export const countCapabilitiesByKind = (items: CapabilityDescriptor[], kind: CapabilityKindFilter): number => (
  kind ? items.filter(item => item.kind === kind).length : items.length
)
