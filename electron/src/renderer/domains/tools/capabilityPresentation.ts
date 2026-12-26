import type { CapabilityDescriptor, CapabilityKind, CapabilityRiskLevel } from '../../../shared/capability'

type TagType = 'success' | 'warning' | 'danger' | 'info' | 'primary'
type Translate = (key: string, params?: Record<string, string | number | boolean | null | undefined>) => string

type CapabilityPresentationOptions = {
  translate: Translate
  descriptionOverrides: () => {
    byId: Record<string, string>
    byName: Record<string, string>
    byDescription: Record<string, string>
  }
  riskOptions: () => Array<{ value: CapabilityRiskLevel; label: string }>
}

export function createCapabilityPresentation(options: CapabilityPresentationOptions) {
  const { translate: t } = options

  function kindLabel(kind: CapabilityKind): string {
    const labels: Record<CapabilityKind, string> = {
      'builtin-tool': t('tools.kind.builtin'),
      'plugin-tool': t('tools.kind.plugin'),
      'mcp-tool': 'MCP',
      skill: 'Skill',
      command: t('tools.kind.command'),
    }
    return labels[kind] || kind
  }

  function kindTagType(kind: CapabilityKind): TagType {
    const map: Record<CapabilityKind, TagType> = {
      'builtin-tool': 'primary',
      'plugin-tool': 'success',
      'mcp-tool': 'warning',
      skill: 'danger',
      command: 'info',
    }
    return map[kind]
  }

  function kindFallbackDescription(kind: CapabilityKind): string {
    const map: Record<CapabilityKind, string> = {
      'builtin-tool': t('tools.kindFallback.builtin'),
      'plugin-tool': t('tools.kindFallback.plugin'),
      'mcp-tool': t('tools.kindFallback.mcp'),
      skill: t('tools.kindFallback.skill'),
      command: t('tools.kindFallback.command'),
    }
    return map[kind]
  }

  function normalizeDescriptionKey(value?: string): string {
    return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase()
  }

  function displayCapabilityDescription(item: CapabilityDescriptor): string {
    const overrides = options.descriptionOverrides()
    const idOverride = overrides.byId[item.id]
    if (idOverride) return idOverride
    const nameOverride = overrides.byName[item.name]
    if (nameOverride) return nameOverride
    const rawDescriptionOverride = overrides.byDescription[normalizeDescriptionKey(item.description)]
    if (rawDescriptionOverride) return rawDescriptionOverride
    return item.description || kindFallbackDescription(item.kind)
  }

  function executionLabel(item: CapabilityDescriptor): string {
    if (item.requiresApproval) return t('tools.execution.confirm')
    if (['mcp-tool', 'plugin-tool'].includes(item.kind)) return t('tools.execution.serviceGrants')
    if (['high', 'critical'].includes(item.riskLevel)) return t('tools.execution.highRiskFree')
    return t('tools.execution.direct')
  }

  function ownerLabel(owner?: string): string {
    if (!owner) return t('tools.state.notDeclared')
    const labels: Record<string, string> = {
      'yuizaki.builtin-tools': t('tools.source.builtin'),
      'yuizaki.companion-orchestrator': t('tools.owner.companionOrchestrator'),
      'yuizaki.task-router': t('tools.owner.taskRouter'),
    }
    if (owner.startsWith('plugin:')) return t('tools.owner.pluginPrefix', { name: owner.slice('plugin:'.length) })
    if (owner.startsWith('mcp:')) return `MCP ${owner.slice('mcp:'.length)}`
    return labels[owner] || owner
  }

  function riskLabel(risk: CapabilityRiskLevel): string {
    return options.riskOptions().find(item => item.value === risk)?.label || risk
  }

  function riskTagType(risk: CapabilityRiskLevel): TagType {
    const map: Record<CapabilityRiskLevel, TagType> = {
      safe: 'success', low: 'info', medium: 'warning', high: 'danger', critical: 'danger',
    }
    return map[risk]
  }

  function riskHint(item: CapabilityDescriptor): string {
    if (item.requiresApproval) return t('tools.riskHint.confirm')
    if (['mcp-tool', 'plugin-tool'].includes(item.kind)) return t('tools.riskHint.serviceGrants')
    if (['high', 'critical'].includes(item.riskLevel)) return t('tools.riskHint.high')
    if (item.riskLevel === 'medium') return t('tools.riskHint.medium')
    return t('tools.riskHint.default')
  }

  function capabilityTags(item: CapabilityDescriptor): string[] {
    return [...(item.tags || []), ...(item.contributionCategories || [])]
  }

  function schemaFieldNames(schema?: Record<string, unknown>): string[] {
    if (!schema) return []
    const properties = schema.properties
    if (isRecord(properties)) return Object.keys(properties)
    return Object.keys(schema)
  }

  function schemaSummary(schema?: Record<string, unknown>): string {
    const fields = schemaFieldNames(schema)
    if (!fields.length) return t('tools.schema.noFields')
    if (fields.length <= 4) return fields.join(', ')
    return `${fields.slice(0, 4).join(', ')} +${fields.length - 4}`
  }

  function schemaPreview(schema?: Record<string, unknown>): string {
    if (!schema || !Object.keys(schema).length) return '{}'
    try { return JSON.stringify(schema, null, 2) } catch { return '{...}' }
  }

  function formatTimeout(timeoutMs?: number): string {
    if (!timeoutMs) return t('tools.timeout.default')
    if (timeoutMs >= 1000) return `${Math.round(timeoutMs / 1000)}s`
    return `${timeoutMs}ms`
  }

  return {
    kindLabel, kindTagType, kindFallbackDescription, normalizeDescriptionKey,
    displayCapabilityDescription, executionLabel, ownerLabel, riskLabel,
    riskTagType, riskHint, capabilityTags, schemaFieldNames, schemaSummary,
    schemaPreview, formatTimeout,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
