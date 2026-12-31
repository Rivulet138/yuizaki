import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, h, nextTick, reactive } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { useAppOrchestrator } from './useAppOrchestrator'

const mocks = vi.hoisted(() => ({
  workspace: {} as Record<string, unknown>, session: {} as Record<string, unknown>, chat: {} as Record<string, unknown>,
  syncFromBackend: vi.fn(), activate: vi.fn(), loadSessions: vi.fn(), loadHistory: vi.fn(),
  initChatStore: vi.fn(), setWorkspaceContext: vi.fn(), loadCompanions: vi.fn(), setActiveCompanion: vi.fn(),
  applyRuntime: vi.fn(), syncIdle: vi.fn(), updateBinding: vi.fn(), warn: vi.fn(),
}))
vi.mock('@/stores/workspaceStore', () => ({ useWorkspaceStore: () => mocks.workspace }))
vi.mock('@/stores/sessionStore', () => ({ useSessionStore: () => mocks.session }))
vi.mock('@/stores/chatStore', () => ({ useChatStore: () => mocks.chat }))
vi.mock('@/stores/companionStore', () => ({ useCompanionStore: () => ({
  activeCompanionId: 'default', loadCompanions: mocks.loadCompanions, setActiveCompanion: mocks.setActiveCompanion,
}) }))
vi.mock('../composables/useCompanionRuntimeBridge', () => ({ useCompanionRuntimeBridge: () => ({
  applyActiveCompanionRuntime: mocks.applyRuntime, syncCompanionIdleProfile: mocks.syncIdle, handleCompanionChange: mocks.updateBinding,
}) }))
vi.mock('@/logger', () => ({ logger: { warn: mocks.warn } }))

const renderer = createRenderer<object, object>({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText() {}, setElementText() {}, insert() {}, remove() {}, patchProp() {},
  parentNode: () => null, nextSibling: () => null,
})
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
const flush = async () => { await new Promise<void>(resolve => setImmediate(resolve)); await nextTick() }
const workspaces = () => ['default', 'audit-a', 'audit-b'].map(id => ({
  id, context: { activeTab: 'memory', modelId: `${id}-model`, modelType: 'vrm' },
}))

describe('app workspace route ownership', () => {
  let app: ReturnType<typeof renderer.createApp> | undefined
  let router: Router
  let orchestrator: ReturnType<typeof useAppOrchestrator>
  let workspace: { activeWorkspaceId: string; workspaces: ReturnType<typeof workspaces> }
  let session: { activeSessionId: string; sessions: { id: string; workspace_id: string }[] }
  let chat: { workspaceId: string; sessionId: string }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('window', { location: { href: 'http://app.test/#/w/audit-a/settings' } })
    vi.stubGlobal('document', { documentElement: { dataset: {} } })
    workspace = reactive({ activeWorkspaceId: 'default', workspaces: workspaces().slice(0, 1) })
    session = reactive({ activeSessionId: 'default', sessions: [] })
    chat = { workspaceId: '', sessionId: '' }
    mocks.workspace = Object.assign(workspace, {
      get activeWorkspace() { return workspace.workspaces.find(item => item.id === workspace.activeWorkspaceId) || workspace.workspaces[0]! },
      syncFromBackend: mocks.syncFromBackend, setActiveWorkspaceSynced: mocks.activate,
    })
    // Keep the store getters reactive when its selected workspace/session changes.
    Object.defineProperty(mocks.workspace, 'activeWorkspace', { get: () => workspace.workspaces.find(item => item.id === workspace.activeWorkspaceId) || workspace.workspaces[0]! })
    mocks.session = session
    Object.assign(mocks.session, {
      loadSessions: mocks.loadSessions,
      setActiveSession: (id: string) => { session.activeSessionId = id },
    })
    Object.defineProperty(mocks.session, 'activeSession', { configurable: true, get: () => session.activeSessionId === 'default' ? null : { id: session.activeSessionId } })
    mocks.chat = { initChatStore: mocks.initChatStore, loadHistory: mocks.loadHistory, setWorkspaceContext: mocks.setWorkspaceContext }
    mocks.setWorkspaceContext.mockImplementation((workspaceId: string, sessionId: string) => { chat.workspaceId = workspaceId; chat.sessionId = sessionId })
    mocks.syncFromBackend.mockImplementation(async () => { workspace.workspaces = workspaces() })
    mocks.activate.mockImplementation(async (id: string) => {
      if (!workspace.workspaces.some(item => item.id === id)) throw new Error(`Workspace not found: ${id}`)
      workspace.activeWorkspaceId = id
    })
    mocks.loadSessions.mockImplementation(async () => { session.activeSessionId = `${workspace.activeWorkspaceId}-session` })
    mocks.loadCompanions.mockResolvedValue(undefined)
    mocks.applyRuntime.mockResolvedValue(undefined)
    mocks.loadHistory.mockResolvedValue(undefined)
    mocks.syncIdle.mockResolvedValue(undefined)
    router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/', component: {} },
      { path: '/w/:workspaceId/:tab/:sessionId?', component: {} },
    ] })
  })
  afterEach(() => { app?.unmount(); app = undefined; vi.unstubAllGlobals() })

  const mount = async (path = '/w/audit-a/settings') => {
    await router.push(path)
    app = renderer.createApp({ setup() { orchestrator = useAppOrchestrator(); return () => h('div') } })
    app.use(router)
    app.mount({})
    await flush()
  }

  it('selects a bookmarked workspace after backend discovery before loading its sessions and history', async () => {
    await mount()
    expect(workspace.activeWorkspaceId).toBe('audit-a')
    expect(chat.workspaceId).toBe('audit-a')
    expect(mocks.loadHistory).toHaveBeenCalledWith('audit-a-session', 'audit-a')
    expect(router.currentRoute.value.path).toBe('/w/audit-a/settings')
    expect(document.documentElement.dataset['yuizakiAppReady']).toBe('true')
  })

  it('starts workspace discovery while companion loading is pending', async () => {
    const pending = deferred()
    mocks.loadCompanions.mockReturnValueOnce(pending.promise)
    await mount()
    expect(mocks.syncFromBackend).toHaveBeenCalledOnce()
    expect(mocks.activate).not.toHaveBeenCalled()
    pending.resolve()
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-a')
  })

  it('uses the latest route if navigation changes while backend discovery is pending', async () => {
    const pending = deferred()
    mocks.syncFromBackend.mockImplementationOnce(async () => { await pending.promise; workspace.workspaces = workspaces() })
    await mount()
    await router.push('/w/audit-b/prompt')
    pending.resolve()
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-b')
    expect(mocks.activate).not.toHaveBeenCalledWith('audit-a')
    expect(mocks.loadHistory).toHaveBeenCalledWith('audit-b-session', 'audit-b')
    expect(router.currentRoute.value.path).toBe('/w/audit-b/prompt')
  })

  it('follows SPA navigation and browser back/forward without adding navigation entries', async () => {
    await mount()
    const push = vi.spyOn(router, 'push')
    const replace = vi.spyOn(router, 'replace')
    await router.push('/w/audit-b/memory')
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-b')
    expect(chat.workspaceId).toBe('audit-b')
    await router.push('/w/audit-a/prompt')
    await flush()
    router.back()
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-b')
    expect(router.currentRoute.value.path).toBe('/w/audit-b/memory')
    router.forward()
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-a')
    expect(chat.workspaceId).toBe('audit-a')
    expect(router.currentRoute.value.path).toBe('/w/audit-a/prompt')
    expect(push).toHaveBeenCalledTimes(2)
    expect(replace).not.toHaveBeenCalled()
  })

  it.each(['startup', 'SPA'] as const)('falls back from an unknown workspace during %s', async (mode) => {
    await mount(mode === 'startup' ? '/w/missing/settings' : undefined)
    if (mode === 'SPA') { await router.push('/w/missing/settings'); await flush() }
    expect(router.currentRoute.value.path).toBe('/w/default/chat')
    expect(workspace.activeWorkspaceId).toBe('default')
    expect(chat.workspaceId).toBe('default')
    expect(mocks.activate).not.toHaveBeenCalledWith('missing')
  })

  it('restores the confirmed route on failure and retries the rejected workspace', async () => {
    await mount()
    mocks.activate.mockRejectedValueOnce(new Error('activation rejected'))
    await router.push('/w/audit-b/memory')
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-a')
    expect(router.currentRoute.value.path).toBe('/w/audit-a/settings')
    expect(orchestrator.workspaceRouteReady.value).toBe(true)
    expect(orchestrator.failedWorkspaceRoute.value).toBe('/w/audit-b/memory')
    orchestrator.retryWorkspaceNavigation()
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-b')
    expect(router.currentRoute.value.path).toBe('/w/audit-b/memory')
    expect(orchestrator.failedWorkspaceRoute.value).toBe('')
    expect(mocks.applyRuntime).toHaveBeenCalledTimes(1)
    expect(mocks.syncIdle).toHaveBeenCalled()
  })

  it('only opens the requested session after its workspace is acknowledged', async () => {
    await mount()
    session.sessions = [{ id: 'selected', workspace_id: 'audit-b' }]
    const pending = deferred()
    mocks.activate.mockImplementationOnce(async (id: string) => { await pending.promise; workspace.activeWorkspaceId = id })
    await router.push('/w/audit-b/chat/selected')
    await flush()
    expect(orchestrator.workspaceRouteReady.value).toBe(false)
    expect(chat.workspaceId).toBe('audit-a')
    orchestrator.handleCompanionChange('other-role')
    expect(mocks.updateBinding).not.toHaveBeenCalled()
    await router.replace('/w/audit-b/chat/selected?view=thread')
    pending.resolve()
    await flush()
    expect(orchestrator.workspaceRouteReady.value).toBe(true)
    orchestrator.handleCompanionChange('other-role')
    expect(mocks.updateBinding).toHaveBeenCalledExactlyOnceWith('other-role')
    expect(mocks.loadHistory).toHaveBeenLastCalledWith('selected', 'audit-b')
    expect(mocks.activate.mock.calls.filter(([id]) => id === 'audit-b')).toHaveLength(1)
  })

  it('honors same-workspace session links and Back without reactivating the workspace', async () => {
    session.sessions = [
      { id: 'one', workspace_id: 'audit-a' },
      { id: 'two', workspace_id: 'audit-a' },
    ]
    await mount('/w/audit-a/chat/one')
    await router.push('/w/audit-a/chat/two')
    await flush()
    expect(session.activeSessionId).toBe('two')
    expect(mocks.loadHistory).toHaveBeenLastCalledWith('two', 'audit-a')
    router.back()
    await flush()
    expect(session.activeSessionId).toBe('one')
    expect(mocks.loadHistory).toHaveBeenLastCalledWith('one', 'audit-a')
    expect(mocks.activate).toHaveBeenCalledTimes(1)
  })

  it('does not open the wrong conversation when a deep-linked session cannot be confirmed', async () => {
    await mount()
    mocks.loadSessions.mockRejectedValueOnce(new Error('session list unavailable'))
    await router.push('/w/audit-b/chat/selected')
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-b')
    expect(orchestrator.workspaceRouteReady.value).toBe(false)
    expect(orchestrator.failedWorkspaceReason.value).toBe('sessions')
    expect(mocks.loadHistory).toHaveBeenCalledTimes(1)
    await orchestrator.retryWorkspaceNavigation()
    expect(orchestrator.failedWorkspaceReason.value).toBe('session-not-found')
    expect(orchestrator.workspaceRouteReady.value).toBe(false)
    session.sessions = [{ id: 'selected', workspace_id: 'audit-b' }]
    await orchestrator.retryWorkspaceNavigation()
    expect(orchestrator.workspaceRouteReady.value).toBe(true)
    expect(mocks.loadHistory).toHaveBeenLastCalledWith('selected', 'audit-b')
    expect(mocks.activate.mock.calls.filter(([id]) => id === 'audit-b')).toHaveLength(1)
  })

  it('keeps the original retry target if confirming the recovery route also fails', async () => {
    await mount()
    mocks.activate.mockRejectedValueOnce(new Error('B unavailable')).mockRejectedValueOnce(new Error('A unavailable'))
    await router.push('/w/audit-b/memory')
    await flush()
    expect(router.currentRoute.value.path).toBe('/w/audit-a/settings')
    expect(orchestrator.failedWorkspaceRoute.value).toBe('/w/audit-b/memory')
    await orchestrator.retryWorkspaceNavigation()
    await flush()
    expect(router.currentRoute.value.path).toBe('/w/audit-b/memory')
    expect(orchestrator.workspaceRouteReady.value).toBe(true)
  })

  it('does not resume an old synchronization after selecting another route', async () => {
    await mount('/w/default/settings')
    const pending = deferred()
    mocks.activate.mockImplementationOnce(async (id: string) => { workspace.activeWorkspaceId = id; await pending.promise })
    const switching = router.push('/w/audit-a/settings')
    await flush()
    await router.push('/w/audit-b/prompt')
    await flush()
    const loads = mocks.loadSessions.mock.calls.length
    pending.resolve()
    await switching
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-b')
    expect(chat.workspaceId).toBe('audit-b')
    expect(mocks.loadSessions).toHaveBeenCalledTimes(loads)
    expect(router.currentRoute.value.path).toBe('/w/audit-b/prompt')
  })

  it('invalidates an old synchronization through an A/B/A route round trip', async () => {
    await mount('/w/default/settings')
    const pending = deferred()
    mocks.activate.mockImplementationOnce(async (id: string) => { workspace.activeWorkspaceId = id; await pending.promise })
    await router.push('/w/audit-a/settings')
    await flush()
    await router.push('/w/audit-b/settings')
    await flush()
    await router.push('/w/audit-a/prompt')
    await flush()
    const loads = mocks.loadSessions.mock.calls.length
    pending.resolve()
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-a')
    expect(mocks.loadSessions).toHaveBeenCalledTimes(loads)
    expect(router.currentRoute.value.path).toBe('/w/audit-a/prompt')
  })

  it('does not publish readiness after a superseded session load', async () => {
    await mount()
    const pending = deferred()
    mocks.loadSessions.mockReturnValueOnce(pending.promise)
    const switching = router.push('/w/audit-b/memory')
    await flush()
    await router.push('/w/audit-a/prompt')
    await flush()
    pending.resolve()
    await switching
    await flush()
    expect(workspace.activeWorkspaceId).toBe('audit-a')
    expect(router.currentRoute.value.path).toBe('/w/audit-a/prompt')
    expect(orchestrator.workspaceRouteReady.value).toBe(true)
  })

  it('does not resume a pending workspace synchronization after unmount', async () => {
    await mount()
    const push = vi.spyOn(router, 'push')
    const pending = deferred()
    mocks.activate.mockImplementationOnce(async (id: string) => { workspace.activeWorkspaceId = id; await pending.promise })
    const switching = router.replace('/w/audit-b/memory')
    await flush()
    const loads = mocks.loadSessions.mock.calls.length
    app!.unmount(); app = undefined
    pending.resolve()
    await switching
    expect(mocks.loadSessions).toHaveBeenCalledTimes(loads)
    expect(push).not.toHaveBeenCalled()
  })
  it('makes a workspace panel ready before its background session refresh completes', async () => {
    const pending = deferred()
    mocks.loadSessions.mockReturnValueOnce(pending.promise)
    await mount('/w/audit-a/settings')
    expect(orchestrator.workspaceRouteReady.value).toBe(true)
    expect(mocks.loadSessions).toHaveBeenCalledOnce()
    pending.resolve()
    await flush()
  })

})
