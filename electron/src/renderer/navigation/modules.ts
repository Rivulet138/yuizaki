import {
  ChatDotRound,
  Collection,
  Connection,
  DataAnalysis,
  MagicStick,
  Operation,
  Setting,
  StarFilled,
  Tickets,
  Tools,
} from '@element-plus/icons-vue'
import type { AsyncComponentLoader, Component } from 'vue'
import { hasMessage, loadMessagesForPanel, t } from '@/i18n'
import { staticNavigationModuleRecords, type StaticNavigationModuleId } from '../../shared/navigation'

export type NavigationModuleId = StaticNavigationModuleId

const moduleViewLoaders: Record<NavigationModuleId, () => Promise<unknown>> = {
  pet: () => import('@/domains/pet/views/PetControlPanel.vue'),
  chat: () => import('@/domains/chat/views/ChatPanel.vue'),
  prompt: () => import('@/domains/prompt/views/PromptPanel.vue'),
  tool: () => import('@/domains/tools/views/ToolPanel.vue'),
  plugins: () => import('@/domains/plugin/views/PluginManagementPanel.vue'),
  infrastructure: () => import('@/domains/system/views/InfrastructurePanel.vue'),
  'agent-governance': () => import('@/domains/system/views/AgentGovernancePanel.vue'),
  'agent-trace': () => import('@/domains/system/views/AgentTracePanel.vue'),
  'persona-memory': () => import('@/domains/memory/views/PersonaMemoryPanel.vue'),
  settings: () => import('@/domains/settings/views/SettingsPanel.vue'),
  i18n: () => import('@/domains/i18n/views/I18nPanel.vue'),
  memory: () => import('@/domains/memory/views/MemoryPanel.vue'),
}

const moduleViewIcons: Record<NavigationModuleId, Component> = {
  pet: StarFilled,
  chat: ChatDotRound,
  prompt: Tickets,
  tool: Tools,
  plugins: Operation,
  infrastructure: DataAnalysis,
  'agent-governance': Operation,
  'agent-trace': Connection,
  'persona-memory': MagicStick,
  settings: Setting,
  i18n: Setting,
  memory: Collection,
}

const moduleLoadPromises = new Map<NavigationModuleId, Promise<unknown>>()
const loadNavigationModule = async (id: NavigationModuleId): Promise<unknown> => {
  const existing = moduleLoadPromises.get(id)
  if (existing) return existing
  const promise = loadMessagesForPanel(id).then(() => moduleViewLoaders[id]()).catch((error) => {
    moduleLoadPromises.delete(id)
    throw error
  })
  moduleLoadPromises.set(id, promise)
  return promise
}

export const preloadNavigationModule = (id: NavigationModuleId): void => {
  void loadNavigationModule(id).catch((error: unknown) => {
    console.warn(`[Navigation] Preload failed for ${id}`, error)
  })
}

export const enabledNavigationModules = () => staticNavigationModuleRecords.flatMap((module) => {
  const { id } = module
  if (!module.enabled) return []
  const titleKey = `navigation.${id}.title`
  const descKey = `navigation.${id}.desc`
  return [{
    id,
    icon: moduleViewIcons[id],
    loader: () => loadNavigationModule(id) as ReturnType<AsyncComponentLoader>,
    title: hasMessage(titleKey) ? t(titleKey) : id,
    desc: hasMessage(descKey) ? t(descKey) : '',
  }]
})

export const isPanelKey = (value: string): value is NavigationModuleId => {
  return staticNavigationModuleRecords.some((module) => module.id === value)
}
