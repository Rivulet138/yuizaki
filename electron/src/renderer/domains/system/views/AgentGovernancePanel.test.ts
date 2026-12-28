import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRenderer, h, KeepAlive, nextTick, reactive, ref, ssrContextKey, type Ref } from 'vue'
import AgentGovernancePanel from './AgentGovernancePanel.vue'

vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/app/composables/useUiCapabilities', () => ({ useUiCapabilities: () => ({ refresh: async () => {} }) }))
vi.mock('@/shared/components/panel/PanelShell.vue', () => ({ default: {} }))
vi.mock('@/shared/components/feedback/AsyncState.vue', () => ({ default: {} }))
vi.mock('../components/AgentGovernanceAuditCard.vue', () => ({ default: {} }))
vi.mock('../components/AgentGovernanceExtensionsCard.vue', () => ({ default: {} }))
vi.mock('../components/AgentGovernanceMcpCard.vue', () => ({ default: {} }))
vi.mock('../components/AgentGovernancePermissionsCard.vue', () => ({ default: {} }))
vi.mock('../components/ConnectorConfigPane.vue', () => ({ default: {} }))
vi.mock('../components/McpRegistrationCard.vue', () => ({ default: {} }))
vi.mock('element-plus/es/components/alert/style/css', () => ({}))
vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/card/style/css', () => ({}))
vi.mock('element-plus/es/components/empty/style/css', () => ({}))
vi.mock('element-plus/es/components/tab-pane/style/css', () => ({}))
vi.mock('element-plus/es/components/tabs/style/css', () => ({}))
vi.mock('element-plus/es/components/tag/style/css', () => ({}))

const { systemClient, pluginClient } = vi.hoisted(() => ({
  systemClient: {
    permissions: vi.fn(), mcp: vi.fn(), agentPlugins: vi.fn(), connectors: vi.fn(),
    connectorConfig: vi.fn(), connectorDeliveries: vi.fn(), connectorAccount: vi.fn(),
    connectorDelivery: vi.fn(), retryConnectorDelivery: vi.fn(), qqBridgeStatus: vi.fn(),
  },
  pluginClient: { list: vi.fn() },
}))
vi.mock('@/api/client', () => ({ systemClient, pluginClient }))

type View = 'permissions' | 'connectors' | 'mcp' | 'extensions'
interface PanelState {
  activeGovernanceView: Ref<View>
  selectGovernanceView: (view: View) => Promise<unknown> | undefined
  governanceViews: Ref<Array<{ id: View }>>
  pendingViews: Map<View, Promise<void>>
  refreshActiveView: () => Promise<unknown>
  system: { permissions: Ref<{ remembered: object; audit: unknown[] } | null> }
  uncertainDeliveries: Record<string, { eventId: string; attemptCount: number }>
}
const renderer = createRenderer<object, object>({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText() {}, setElementText() {}, patchProp() {}, insert() {}, remove() {},
  parentNode: () => null, nextSibling: () => null,
})
const visible = ref(true)
const route = reactive<{ name: string; params: { workspaceId: string }; query: { view?: string | string[] } }>({
  name: 'agent-governance', params: { workspaceId: 'default' }, query: {},
})
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({
    push: async (target: { query: typeof route.query }) => { route.query = target.query },
  }),
}))
let state: PanelState
const panel = {
  setup(props: unknown, context: unknown) {
    state = Reflect.apply(Reflect.get(AgentGovernancePanel, 'setup'), null, [props, context]) as PanelState
    return () => null
  },
}
const other = { render: () => null }
let app: ReturnType<typeof renderer.createApp>

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  visible.value = true
  route.name = 'agent-governance'
  route.query.view = undefined
  vi.stubGlobal('window', { sessionStorage: { getItem: () => null, setItem: vi.fn() } })
  systemClient.permissions.mockResolvedValue({ remembered: {}, audit: [] })
  systemClient.mcp.mockResolvedValue({ servers: {} })
  systemClient.agentPlugins.mockResolvedValue({ plugins: [] })
  pluginClient.list.mockResolvedValue({ plugins: [] })
  systemClient.connectors.mockResolvedValue({ connectors: [] })
  systemClient.connectorConfig.mockResolvedValue({ enabled: false })
  systemClient.connectorDeliveries.mockResolvedValue({ items: [] })
  systemClient.connectorAccount.mockResolvedValue({})
  systemClient.qqBridgeStatus.mockResolvedValue({ bridge: { state: 'awaiting_scan' } })
  app = renderer.createApp({ render: () => h(KeepAlive, null, { default: () => h(visible.value ? panel : other) }) })
  app.provide(ssrContextKey, { modules: new Set() })
})

afterEach(() => {
  app.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const select = async (view: View) => {
  await state.selectGovernanceView(view)
  await nextTick()
}

it('opens Permissions first and loads other snapshots only when selected', async () => {
  app.mount({})
  await vi.advanceTimersByTimeAsync(0)
  expect(state.governanceViews.value.map(({ id }) => id)).toEqual(['permissions', 'connectors', 'mcp', 'extensions'])
  expect(state.activeGovernanceView.value).toBe('permissions')
  expect(state.system.permissions.value).toEqual({ remembered: {}, audit: [] })
  expect(systemClient.connectors).not.toHaveBeenCalled()
  expect(systemClient.connectorConfig).not.toHaveBeenCalled()
  expect(systemClient.connectorDeliveries).not.toHaveBeenCalled()
  expect(systemClient.qqBridgeStatus).not.toHaveBeenCalled()
  expect(systemClient.mcp).not.toHaveBeenCalled()
  expect(systemClient.agentPlugins).not.toHaveBeenCalled()

  await select('mcp')
  expect(route.query.view).toBe('mcp')
  expect(systemClient.mcp).toHaveBeenCalledTimes(1)
  await select('extensions')
  expect(systemClient.agentPlugins).toHaveBeenCalledTimes(1)
  expect(pluginClient.list).not.toHaveBeenCalled()
  expect(systemClient.mcp).toHaveBeenCalledTimes(1)

  systemClient.connectors.mockReturnValue(new Promise(() => {}))
  await select('connectors')
  expect(systemClient.connectorDeliveries).toHaveBeenCalledWith('telegram', 20)
  expect(state.pendingViews.has('connectors')).toBe(true)
  await select('permissions')
  expect(systemClient.permissions).toHaveBeenCalledTimes(2)
})

it('refreshes the extensions list without loading any connector lists', async () => {
  route.query.view = 'extensions'
  app.mount({})
  await vi.advanceTimersByTimeAsync(0)

  const first = state.refreshActiveView()
  expect(state.refreshActiveView()).toBe(first)
  await first
  expect(systemClient.agentPlugins).toHaveBeenCalledTimes(2)
  expect(pluginClient.list).not.toHaveBeenCalled()
  expect(systemClient.mcp).not.toHaveBeenCalled()
  expect(systemClient.connectors).not.toHaveBeenCalled()
  expect(systemClient.connectorConfig).not.toHaveBeenCalled()
  expect(systemClient.connectorDeliveries).not.toHaveBeenCalled()
  expect(systemClient.permissions).not.toHaveBeenCalled()
})

it('looks up a saved unknown delivery on entry and keeps retry locked', async () => {
  vi.stubGlobal('window', { sessionStorage: {
    getItem: () => JSON.stringify({ 'telegram:original': { eventId: 'event', attemptCount: 1 } }),
    setItem: vi.fn(),
  } })
  systemClient.connectorDelivery.mockResolvedValue({ found: false, delivery: null })
  app.mount({})
  await vi.advanceTimersByTimeAsync(0)
  expect(systemClient.connectorDelivery).toHaveBeenCalledExactlyOnceWith('telegram', 'original')
  expect(state.uncertainDeliveries['telegram:original']).toEqual({ eventId: 'event', attemptCount: 1 })
  expect(systemClient.retryConnectorDelivery).not.toHaveBeenCalled()
  expect(systemClient.connectorDeliveries).not.toHaveBeenCalled()
})

it('opens the requested integration directly and reloads only that tab', async () => {
  route.query.view = ['mcp', 'connectors']
  app.mount({})
  await vi.advanceTimersByTimeAsync(0)
  expect(state.activeGovernanceView.value).toBe('mcp')
  expect(systemClient.mcp).toHaveBeenCalledOnce()
  expect(systemClient.permissions).not.toHaveBeenCalled()
  expect(systemClient.connectors).not.toHaveBeenCalled()

  route.query.view = 'connectors'
  await vi.advanceTimersByTimeAsync(0)
  expect(state.activeGovernanceView.value).toBe('connectors')
  expect(systemClient.connectorDeliveries).toHaveBeenCalledWith('telegram', 20)

  route.query.view = 'unknown'
  await vi.advanceTimersByTimeAsync(0)
  expect(state.activeGovernanceView.value).toBe('permissions')
  expect(systemClient.permissions).toHaveBeenCalledOnce()
})

it('polls the QQ bridge only in the active Connectors view and resumes on reentry', async () => {
  app.mount({})
  await vi.advanceTimersByTimeAsync(0)
  await select('connectors')
  expect(systemClient.qqBridgeStatus).toHaveBeenCalledTimes(1)
  await select('mcp')
  await vi.advanceTimersByTimeAsync(5000)
  expect(systemClient.qqBridgeStatus).toHaveBeenCalledTimes(1)

  await select('connectors')
  await vi.advanceTimersByTimeAsync(5000)
  expect(systemClient.qqBridgeStatus).toHaveBeenCalledTimes(3)

  visible.value = false
  await nextTick()
  await vi.advanceTimersByTimeAsync(5000)
  expect(systemClient.qqBridgeStatus).toHaveBeenCalledTimes(3)

  visible.value = true
  await nextTick()
  expect(state.activeGovernanceView.value).toBe('connectors')
  await vi.advanceTimersByTimeAsync(5000)
  expect(systemClient.qqBridgeStatus).toHaveBeenCalledTimes(5)
})
