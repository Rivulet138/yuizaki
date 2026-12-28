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
import { hasMessage, t } from '@/i18n'
import { staticNavigationModuleRecords, type StaticNavigationModuleId } from '../../shared/navigation'

export type NavigationModuleId = StaticNavigationModuleId

const moduleViewDefinitions: Record<NavigationModuleId, { icon: Component; loader: AsyncComponentLoader }> = {
  pet: { icon: StarFilled, loader: () => import('@/domains/pet/views/PetControlPanel.vue') },
  chat: { icon: ChatDotRound, loader: () => import('@/domains/chat/views/ChatPanel.vue') },
  prompt: { icon: Tickets, loader: () => import('@/domains/prompt/views/PromptPanel.vue') },
  tool: { icon: Tools, loader: () => import('@/domains/tools/views/ToolPanel.vue') },
  plugins: { icon: Operation, loader: () => import('@/domains/plugin/views/PluginManagementPanel.vue') },
  infrastructure: { icon: DataAnalysis, loader: () => import('@/domains/system/views/InfrastructurePanel.vue') },
  'agent-governance': { icon: Operation, loader: () => import('@/domains/system/views/AgentGovernancePanel.vue') },
  'agent-trace': { icon: Connection, loader: () => import('@/domains/system/views/AgentTracePanel.vue') },
  'persona-memory': { icon: MagicStick, loader: () => import('@/domains/memory/views/PersonaMemoryPanel.vue') },
  settings: { icon: Setting, loader: () => import('@/domains/settings/views/SettingsPanel.vue') },
  i18n: { icon: Setting, loader: () => import('@/domains/i18n/views/I18nPanel.vue') },
  memory: { icon: Collection, loader: () => import('@/domains/memory/views/MemoryPanel.vue') },
}

export const enabledNavigationModules = () => staticNavigationModuleRecords.flatMap((module) => {
  const { id } = module
  if (!module.enabled) return []
  const titleKey = `navigation.${id}.title`
  const descKey = `navigation.${id}.desc`
  return [{
    id,
    ...moduleViewDefinitions[id],
    title: hasMessage(titleKey) ? t(titleKey) : id,
    desc: hasMessage(descKey) ? t(descKey) : '',
  }]
})

export const isPanelKey = (value: string): value is NavigationModuleId => {
  return staticNavigationModuleRecords.some((module) => module.id === value)
}
