import { t } from '@/i18n'
import { describePetEvent } from '@/i18n/petEventText'
import { getDesktopPetEventDefinition } from '../../../shared/plugin'
import type { DesktopPetEventName, DesktopPetPlugin, PluginContributionCategory, PluginRuntimeState } from '../../../shared/plugin'

export type StatusFilter = 'all' | 'problem' | PluginRuntimeState['status']
export type CategoryFilter = 'all' | Exclude<PluginContributionCategory, 'ui'>

export const statusTagType = (status?: PluginRuntimeState['status']) => {
  if (status === 'loaded') return 'success'
  if (status === 'degraded') return 'warning'
  if (status === 'blocked' || status === 'error') return 'danger'
  return 'info'
}

export const statusLabel = (status?: PluginRuntimeState['status']) => {
  const labels: Record<PluginRuntimeState['status'], string> = {
    loaded: t('pluginPanel.statusLoaded'),
    degraded: t('pluginPanel.statusDegraded'),
    blocked: t('pluginPanel.statusBlocked'),
    error: t('pluginPanel.statusError'),
  }
  return status && Object.hasOwn(labels, status) ? labels[status] : t('pluginPanel.statusUnknown')
}

export const petEventLabel = (event: DesktopPetEventName) => describePetEvent(getDesktopPetEventDefinition(event)).label

export const pluginSkillSummary = (plugin: DesktopPetPlugin & { lastError?: string }) => {
  if (plugin.lastError && plugin.lastError !== '—') {
    return t('pluginPanel.checkLastError')
  }
  const primaryTool = plugin.toolCapabilities?.[0]
  if (primaryTool) {
    return primaryTool.desc || t('pluginPanel.toolSummary', { tool: primaryTool.name })
  }
  const primaryModel = plugin.modelProviders?.[0]
  if (primaryModel) {
    return t('pluginPanel.modelSummary', { type: primaryModel.modelType.toUpperCase(), name: primaryModel.name })
  }
  const primaryEvent = plugin.petEvents?.[0]
  if (primaryEvent) {
    return primaryEvent.description || t('pluginPanel.eventSummary', { event: petEventLabel(primaryEvent.event) })
  }
  return t('pluginPanel.installedNoCapability')
}

export const pluginPermissionCount = (plugin: DesktopPetPlugin) =>
  plugin.permissions.routes.length
  + plugin.permissions.toolScopes.length
  + plugin.permissions.modelScopes.length
  + (plugin.permissions.agentBridge ? 1 : 0)
  + (plugin.permissions.allowedHosts?.length ?? 0)
  + (plugin.permissions.allowedPaths?.length ?? 0)
  + (plugin.permissions.allowedCommands?.length ?? 0)
