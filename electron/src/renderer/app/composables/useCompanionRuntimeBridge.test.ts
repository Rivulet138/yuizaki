import { beforeEach, expect, it, vi } from 'vitest'
import { useCompanionRuntimeBridge } from './useCompanionRuntimeBridge'

const mocks = vi.hoisted(() => ({
  workspace: { activeWorkspaceId: 'alpha', updateWorkspaceRemote: vi.fn() },
  companions: { activeCompanion: { id: 'pet-alpha', emotion_state: 'calm', voice_profile: { lang: 'en' } }, setActiveCompanion: vi.fn() },
  setPrompt: vi.fn(), setModelSelection: vi.fn(), updateIdleProfile: vi.fn(), runtime: vi.fn(),
  loadSettings: vi.fn(), saveSettings: vi.fn(),
  error: vi.fn(), warn: vi.fn(),
}))
vi.mock('@/stores/workspaceStore', () => ({ useWorkspaceStore: () => mocks.workspace }))
vi.mock('@/stores/companionStore', () => ({ useCompanionStore: () => mocks.companions }))
vi.mock('@/stores/chatStore', () => ({ useChatStore: () => ({ chatOptions: {}, setCompanionPersonaPrompt: mocks.setPrompt }) }))
vi.mock('./useProactiveControls', () => ({ useProactiveControls: () => ({}) }))
vi.mock('@/api/client', () => ({
  petControlClient: { updateCompanionIdleProfile: mocks.updateIdleProfile, setModelSelection: mocks.setModelSelection },
  systemClient: { companionRuntime: mocks.runtime },
  settingsClient: { load: mocks.loadSettings, save: mocks.saveSettings },
}))
vi.mock('@/i18n', () => ({ currentLocale: { value: 'zh-CN' }, t: (key: string) => key }))
vi.mock('@/logger', () => ({ logger: { error: mocks.error, warn: mocks.warn } }))
vi.mock('element-plus', () => ({ ElMessage: { error: mocks.error } }))
vi.mock('../runtime/companionRuntime', () => ({
  createCompanionRuntimeController: () => ({ configure: vi.fn() }),
  installCompanionRuntimeController: vi.fn(),
}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.workspace.activeWorkspaceId = 'alpha'
})

it('projects the companion without reading or writing global TTS settings', async () => {
  mocks.runtime.mockResolvedValueOnce({ active_workspace_id: 'alpha', active_companion: { id: 'pet-alpha' } })
  await useCompanionRuntimeBridge().applyActiveCompanionRuntime()
  expect(mocks.updateIdleProfile).toHaveBeenCalledOnce()
  expect(mocks.loadSettings).not.toHaveBeenCalled()
  expect(mocks.saveSettings).not.toHaveBeenCalled()
})

it('does not promote a role when the backend rejected the workspace binding', async () => {
  mocks.workspace.updateWorkspaceRemote.mockRejectedValueOnce(new Error('save rejected'))
  await useCompanionRuntimeBridge().handleCompanionChange('new-pet')
  expect(mocks.workspace.updateWorkspaceRemote).toHaveBeenCalledWith('alpha', { companion_profile_id: 'new-pet' })
  expect(mocks.companions.setActiveCompanion).not.toHaveBeenCalled()
  expect(mocks.setPrompt).not.toHaveBeenCalled()
  expect(mocks.setModelSelection).not.toHaveBeenCalled()
  expect(mocks.error).toHaveBeenCalledWith('dialogs.workspace.saveFailed')
})

it('does not apply another workspace relationship to the selected pet', async () => {
  mocks.runtime.mockResolvedValueOnce({
    active_workspace_id: 'beta', active_companion: { id: 'pet-alpha' }, companion_state: { mood: 'angry' },
  })
  await useCompanionRuntimeBridge().syncCompanionIdleProfile()
  expect(mocks.updateIdleProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mood: 'calm' }))
})

it('discards a pending idle profile if the user has switched workspaces', async () => {
  let resolve!: (value: unknown) => void
  mocks.runtime.mockReturnValueOnce(new Promise(done => { resolve = done }))
  const syncing = useCompanionRuntimeBridge().syncCompanionIdleProfile()
  mocks.workspace.activeWorkspaceId = 'beta'
  resolve({ active_workspace_id: 'alpha', active_companion: { id: 'pet-alpha' }, companion_state: { mood: 'angry' } })
  await syncing
  expect(mocks.updateIdleProfile).not.toHaveBeenCalled()
})

it('only applies the newest idle profile in an A/B/A round trip with the same role', async () => {
  let resolve!: (value: unknown) => void
  mocks.runtime.mockReturnValueOnce(new Promise(done => { resolve = done }))
  const bridge = useCompanionRuntimeBridge()
  const oldAlpha = bridge.syncCompanionIdleProfile()
  mocks.workspace.activeWorkspaceId = 'beta'
  mocks.runtime.mockResolvedValueOnce({ active_workspace_id: 'beta', active_companion: { id: 'pet-alpha' } })
  await bridge.syncCompanionIdleProfile()
  mocks.workspace.activeWorkspaceId = 'alpha'
  mocks.runtime.mockResolvedValueOnce({
    active_workspace_id: 'alpha', active_companion: { id: 'pet-alpha' }, companion_state: { mood: 'happy' },
  })
  await bridge.syncCompanionIdleProfile()
  resolve({ active_workspace_id: 'alpha', active_companion: { id: 'pet-alpha' }, companion_state: { mood: 'angry' } })
  await oldAlpha
  expect(mocks.updateIdleProfile).toHaveBeenCalledTimes(2)
  expect(mocks.updateIdleProfile).toHaveBeenLastCalledWith(expect.objectContaining({ mood: 'happy' }))
})
