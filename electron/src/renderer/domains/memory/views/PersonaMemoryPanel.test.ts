import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, reactive, type EffectScope } from 'vue'
import type { WorkspaceHeartbeatSnapshot } from '@/api/clients/system-client'
import PersonaMemoryPanel from './PersonaMemoryPanel.vue'

const mocks = vi.hoisted(() => ({
  heartbeat: vi.fn(), capabilities: vi.fn(), command: vi.fn(), appendAdvice: vi.fn(), dismissAdvice: vi.fn(),
  workspace: { activeWorkspaceId: 'alpha', activeWorkspace: { companion_profile_id: 'a' } },
  chat: { currentWorkspaceId: 'alpha' },
}))
vi.mock('vue', async original => ({
  ...await original<typeof import('vue')>(),
  onBeforeUnmount: vi.fn(), useSSRContext: () => ({ modules: new Set() }),
}))
vi.mock('@/api/client', () => ({ systemClient: { heartbeat: mocks.heartbeat } }))
vi.mock('@/i18n', () => ({ t: (key: string) => key, currentLocale: { value: 'en-US' } }))
vi.mock('@/stores/workspaceStore', () => ({ useWorkspaceStore: () => reactive(mocks.workspace) }))
vi.mock('@/stores/chatStore', () => ({ useChatStore: () => ({
  state: reactive(mocks.chat), appendLocalAdvice: mocks.appendAdvice, dismissAdvice: mocks.dismissAdvice,
}) }))
vi.mock('@/app/composables/usePanelLifecycle', () => ({ usePanelLifecycle: () => ({ active: { value: true } }) }))
vi.mock('@/app/composables/useUiCapabilities', () => ({ useUiCapabilities: () => ({
  refresh: async () => {}, capability: () => ({ available: true }),
}) }))
vi.mock('@/utils/petControl', () => ({ petControl: { getAvatarCapabilities: mocks.capabilities, triggerAvatarCommand: mocks.command } }))
vi.mock('@/shared/components/panel/PanelShell.vue', () => ({ default: {} }))
vi.mock('element-plus/es/components/tag/style/css', () => ({}))
vi.mock('element-plus/es/components/card/style/css', () => ({}))
vi.mock('element-plus/es/components/descriptions/style/css', () => ({}))
vi.mock('element-plus/es/components/descriptions-item/style/css', () => ({}))
vi.mock('element-plus', () => ({
  ElAlert: {}, ElButton: {}, ElCard: {}, ElDescriptions: {}, ElDescriptionsItem: {}, ElEmpty: {}, ElTable: {}, ElTableColumn: {}, ElTag: {},
  ElMessage: { success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

const event = (workspaceId: string, companionId: string, message: string) => ({
  workspace_id: workspaceId, companion_id: companionId, message, type: 'suggestion',
  at: '', emotion: 'happy', emotion_id: 'happy', motion_group: 'wave', prompt: '', tick: 1,
})
const snapshot = (workspaceId: string, companionId: string): WorkspaceHeartbeatSnapshot => ({
  workspace_id: workspaceId, active_workspace_id: workspaceId, running: false, tick_count: 42,
  active_companion: { id: companionId, name: companionId, model_id: 'same-model' },
  persona: { mood: 'calm', energy: 0, affinity: 0.2 }, events: [],
  behavior_events: [event(workspaceId, companionId, `message-${companionId}`)],
})

let scope: EffectScope
const setup = () => scope.run(() => (PersonaMemoryPanel as any).setup({}, { expose: vi.fn() }))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.workspace.activeWorkspaceId = 'alpha'
  mocks.workspace.activeWorkspace.companion_profile_id = 'a'
  mocks.chat.currentWorkspaceId = 'alpha'
  mocks.capabilities.mockResolvedValue({ capabilities: {
    modelId: 'same-model', modelType: 'live2d', actions: { motion: true, affect: true },
    motions: [{ group: 'wave', index: 0 }], revision: 'revision',
  } })
  scope = effectScope()
})

afterEach(() => scope.stop())

it('filters wrong-scope events and blocks their actions while a role switch loads', async () => {
  const original = snapshot('alpha', 'a')
  original.behavior_events.push(event('beta', 'a', 'other workspace'), event('alpha', 'old', 'old role'))
  mocks.heartbeat.mockResolvedValueOnce(original)
  const panel = setup()
  await panel.loadHeartbeat()
  expect(panel.behaviorSuggestions.value).toEqual(['message-a'])
  expect(panel.canTriggerEmotion.value).toBe(true)
  expect(panel.canPushAdvice.value).toBe(true)
  reactive(mocks.chat).currentWorkspaceId = 'beta'
  panel.pushPromptToAdvice()
  expect(mocks.appendAdvice).not.toHaveBeenCalled()
  reactive(mocks.chat).currentWorkspaceId = 'alpha'
  mocks.appendAdvice.mockReturnValue({ id: 'advice-a' })
  panel.pushPromptToAdvice()
  expect(mocks.appendAdvice).toHaveBeenCalledWith('message-a', 'persona-debug')
  mocks.appendAdvice.mockClear()

  let finish!: (value: WorkspaceHeartbeatSnapshot) => void
  mocks.heartbeat.mockReturnValueOnce(new Promise<WorkspaceHeartbeatSnapshot>(resolve => { finish = resolve }))
  reactive(mocks.workspace).activeWorkspace.companion_profile_id = 'b'
  expect(panel.loading.value).toBe(true)
  expect(panel.heartbeat.value).toBeNull()
  expect(mocks.dismissAdvice).toHaveBeenCalledWith('advice-a')
  panel.pushPromptToAdvice()
  await panel.triggerEmotion()
  await panel.triggerMotion()
  expect(mocks.appendAdvice).not.toHaveBeenCalled()
  expect(mocks.command).not.toHaveBeenCalled()
  finish(original)
  await vi.waitFor(() => expect(panel.loading.value).toBe(false))
  expect(panel.heartbeat.value).toBeNull()
  expect(panel.loadError.value).toContain('memoryView.personaScopeMismatch')
})

it('ignores a late workspace response and distinguishes an empty stopped snapshot from failure', async () => {
  let finish!: (value: WorkspaceHeartbeatSnapshot) => void
  mocks.heartbeat.mockReturnValueOnce(new Promise<WorkspaceHeartbeatSnapshot>(resolve => { finish = resolve }))
  const empty = { ...snapshot('beta', 'a'), active_companion: null, persona: null, behavior_events: [] }
  mocks.heartbeat.mockResolvedValueOnce(empty)
  const panel = setup()
  const late = panel.loadHeartbeat()
  expect(panel.loading.value).toBe(true)
  reactive(mocks.workspace).activeWorkspaceId = 'beta'
  await vi.waitFor(() => expect(panel.loading.value).toBe(false))
  finish(snapshot('alpha', 'a'))
  await late
  expect(mocks.heartbeat.mock.calls).toEqual([['alpha'], ['beta']])
  expect(panel.heartbeat.value).toEqual(empty)
  expect(panel.loadError.value).toBe('')

  mocks.heartbeat.mockRejectedValueOnce(new Error('offline'))
  await panel.loadHeartbeat()
  expect(panel.heartbeat.value).toBeNull()
  expect(panel.loadError.value).toBe('memoryView.personaLoadError')
  expect(panel.loading.value).toBe(false)
})
