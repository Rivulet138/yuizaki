import { describe, expect, it } from 'vitest'
import { staticNavigationModuleRecords } from '../../shared/navigation'
import { localeTables } from '@/i18n/fullCatalog'
import { enabledNavigationModules, isPanelKey } from './modules'
import { advancedFeatureDestinations, advancedSettingsDestinations, buildSidebarRoute, companionSettingsDestinations, panelSidebarGroups, primarySidebarMenus, resolveSidebarView } from './sidebarNavigation'

describe('navigation contract', () => {
  it('keeps every enabled destination unique', () => {
    const enabledIds = staticNavigationModuleRecords
      .filter((module) => module.enabled !== false)
      .map((module) => module.id)

    expect(new Set(enabledIds).size).toBe(enabledIds.length)
  })

  it('keeps every destination labelled in all three locales', () => {
    // Titles used to live in shared/navigation.ts as Chinese strings; they now
    // come from the message tables, so a missing key would ship an empty label.
    for (const module of staticNavigationModuleRecords) {
      for (const locale of ['zh-CN', 'en-US', 'ja-JP'] as const) {
        expect(localeTables[locale][`navigation.${module.id}.title`], `${locale} ${module.id} title`).toBeTruthy()
        expect(localeTables[locale][`navigation.${module.id}.desc`], `${locale} ${module.id} desc`).toBeTruthy()
      }
    }
  })

  it('keeps chat, memory, and system settings as the primary destinations', () => {
    const primaryIds = staticNavigationModuleRecords
      .filter((module) => module.primary === true)
      .map((module) => module.id)

    expect(primaryIds).toEqual(['chat', 'memory', 'settings'])
  })

  it('keeps daily navigation fixed and puts every active secondary destination in settings', () => {
    const enabledMenus = staticNavigationModuleRecords.filter((module) => module.enabled !== false)
    const primaryIds = primarySidebarMenus(enabledMenus).map((module) => module.id)
    const settingsIds = [...companionSettingsDestinations, ...advancedSettingsDestinations]

    expect(primaryIds).toEqual(['chat', 'memory', 'settings'])
    expect(companionSettingsDestinations).toContain('pet')
    expect(companionSettingsDestinations).toContain('agent-governance')
    expect(new Set([...primaryIds, ...settingsIds]).size).toBe(primaryIds.length + settingsIds.length)
    expect(new Set([...primaryIds, ...settingsIds])).toEqual(new Set(enabledMenus.map((module) => module.id)))
  })

  it('restores the October groups without dropping or duplicating current destinations', () => {
    const modules = enabledNavigationModules()
    const groups = panelSidebarGroups(modules)
    const panels = groups.flatMap(({ items }) => items.map(({ id }) => id))
    const primary = primarySidebarMenus(modules).map(({ id }) => id)
    expect(groups.map(({ labelKey }) => labelKey)).toEqual([
      'nav.groupCompanion', 'nav.groupRuntime', 'nav.groupTools', 'nav.groupAudit', 'nav.groupSettings',
    ])
    expect([...primary, ...panels].sort()).toEqual(modules.map(({ id }) => id).sort())
    expect(panelSidebarGroups(modules.filter(({ id }) => id !== 'infrastructure')).map(({ labelKey }) => labelKey))
      .not.toContain('nav.groupRuntime')
    for (const { labelKey, hintKey } of groups) {
      for (const locale of Object.values(localeTables)) {
        expect(locale[labelKey]).toBeTruthy()
        expect(locale[hintKey]).toBeTruthy()
      }
    }
  })

  it('labels the foldout as advanced panels in all three locales', () => {
    expect(localeTables['zh-CN']['nav.advancedPanels']).toBe('高级面板')
    expect(localeTables['en-US']['nav.advancedPanels']).toBe('Advanced Panels')
    expect(localeTables['ja-JP']['nav.advancedPanels']).toBe('詳細パネル')
  })

  it('encodes workspace and menu IDs used by sidebar links', () => {
    expect(buildSidebarRoute('场景 A/1', 'agent-trace')).toBe('/w/%E5%9C%BA%E6%99%AF%20A%2F1/agent-trace')
  })

  it('does not register a standalone SVC route', () => {
    expect(isPanelKey('svc')).toBe(false)
    expect(enabledNavigationModules().map(({ id }) => id)).not.toContain('svc')
  })

  it('links each retained integration to its existing tab with labels in all locales', () => {
    expect(advancedFeatureDestinations.map(({ id, view }) => buildSidebarRoute('default', id, view))).toEqual([
      '/w/default/agent-governance?view=connectors',
      '/w/default/agent-governance?view=mcp',
      '/w/default/agent-governance?view=extensions',
      '/w/default/tool?view=stream',
      '/w/default/tool?view=skills',
      '/w/default/agent-trace?view=schedules',
    ])
    for (const link of advancedFeatureDestinations) {
      if (!('labelKey' in link)) continue
      for (const messages of Object.values(localeTables)) expect(messages[link.labelKey]).toBeTruthy()
    }
    const toolViews = [{ id: 'status' }, { id: 'stream' }] as const
    expect(resolveSidebarView('stream', toolViews, 'status')).toBe('stream')
    expect(resolveSidebarView(['unsupported', 'stream'], toolViews, 'status')).toBe('status')
    expect(resolveSidebarView(undefined, toolViews, 'status')).toBe('status')
  })
})
