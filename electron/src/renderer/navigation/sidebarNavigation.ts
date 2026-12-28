import type { StaticNavigationModuleId } from '../../shared/navigation'

export const primarySidebarMenuIds = ['chat', 'memory', 'settings'] as const

// Appearance, persona, and permission revocation are user controls, not diagnostics.
export const companionSettingsDestinations = ['pet', 'prompt', 'agent-governance'] as const satisfies readonly StaticNavigationModuleId[]

// SVC already has a settings section; deployment is part of infrastructure.
export const advancedSettingsDestinations = [
  'tool', 'plugins', 'agent-trace', 'persona-memory', 'infrastructure', 'i18n',
] as const satisfies readonly StaticNavigationModuleId[]

export const advancedFeatureDestinations = [
  { id: 'agent-governance', view: 'connectors', labelKey: 'governance.view.connectors' },
  { id: 'agent-governance', view: 'mcp', label: 'MCP' },
  { id: 'agent-governance', view: 'extensions', labelKey: 'governance.view.extensions' },
  { id: 'tool', view: 'stream', labelKey: 'tools.view.stream' },
  { id: 'tool', view: 'skills', labelKey: 'tools.view.skills' },
  { id: 'agent-trace', view: 'schedules', labelKey: 'trace.schedules.title' },
] as const satisfies readonly { id: StaticNavigationModuleId; view: string; labelKey?: string; label?: string }[]

const sidebarPanelSections = [
  { labelKey: 'nav.groupCompanion', hintKey: 'nav.hintCompanion', ids: ['prompt', 'pet', 'persona-memory'] },
  { labelKey: 'nav.groupRuntime', hintKey: 'nav.hintRuntime', ids: ['infrastructure'] },
  { labelKey: 'nav.groupTools', hintKey: 'nav.hintTools', ids: ['tool', 'plugins'] },
  { labelKey: 'nav.groupAudit', hintKey: 'nav.hintAudit', ids: ['agent-trace', 'agent-governance'] },
  { labelKey: 'nav.groupSettings', hintKey: 'nav.hintSettings', ids: ['i18n'] },
] as const satisfies readonly { labelKey: string; hintKey: string; ids: readonly StaticNavigationModuleId[] }[]

const menusById = <T extends { id: string }>(menus: readonly T[], ids: readonly string[]): T[] =>
  ids.flatMap((id) => {
    const menu = menus.find((entry) => entry.id === id)
    return menu ? [menu] : []
  })

export const primarySidebarMenus = <T extends { id: string }>(menus: readonly T[]): T[] =>
  menusById(menus, primarySidebarMenuIds)

export const panelSidebarGroups = <T extends { id: string }>(menus: readonly T[]) =>
  sidebarPanelSections.flatMap(({ labelKey, hintKey, ids }) => {
    const items = menusById(menus, ids)
    return items.length ? [{ labelKey, hintKey, items }] : []
  })

export const buildSidebarRoute = (workspaceId: string, menuId: string, view?: string): string =>
  `/w/${encodeURIComponent(workspaceId)}/${encodeURIComponent(menuId)}${view ? `?view=${encodeURIComponent(view)}` : ''}`

export function resolveSidebarView<T extends string>(
  query: string | null | (string | null)[] | undefined,
  views: readonly { id: T }[],
  defaultView: T,
): T {
  const requested = Array.isArray(query) ? query[0] : query
  return views.find(({ id }) => id === requested)?.id ?? defaultView
}
