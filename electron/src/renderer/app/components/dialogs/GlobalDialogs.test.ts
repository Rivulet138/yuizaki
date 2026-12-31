import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, h, nextTick, reactive, ssrContextKey, type Ref } from 'vue'
import GlobalDialogs from './GlobalDialogs.vue'

const mocks = vi.hoisted(() => ({
  dialog: {} as Record<string, unknown>,
  sendPermissionResponse: vi.fn(),
  completePermissionRequest: vi.fn(),
}))

vi.mock('@/stores/dialogStore', () => ({ useDialogStore: () => mocks.dialog }))
vi.mock('@/stores/workspaceStore', () => ({ useWorkspaceStore: () => ({ activeWorkspaceId: 'workspace' }) }))
vi.mock('@/stores/companionStore', () => ({ useCompanionStore: () => ({}) }))
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@/net/socketClient', () => ({ getSocketClient: () => ({ sendPermissionResponse: mocks.sendPermissionResponse }) }))
vi.mock('../../runtime/companionRuntime', () => ({ publishCompanionRuntimeEvent: vi.fn() }))
vi.mock('element-plus', () => ({ ElButton: {}, ElCheckbox: {}, ElDialog: {}, ElMessage: { success: vi.fn(), error: vi.fn() } }))
vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/checkbox/style/css', () => ({}))
vi.mock('element-plus/es/components/dialog/style/css', () => ({}))

const renderer = createRenderer<object, object>({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText() {}, setElementText() {}, insert() {}, remove() {}, patchProp() {},
  parentNode: () => null, nextSibling: () => null,
})

describe('global dialogs lazy workspace drawer', () => {
  let app: ReturnType<typeof renderer.createApp>
  let props: { workspaceReady: boolean }
  let state: { workspaceDrawerOpened: Ref<boolean>; respondPermission: (allow: boolean) => Promise<boolean> }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.sendPermissionResponse.mockResolvedValue(undefined)
    mocks.dialog = reactive({ workspaceDrawerVisible: false, permissionRequest: null, completePermissionRequest: mocks.completePermissionRequest })
    props = reactive({ workspaceReady: true })
    app = renderer.createApp({ setup(_props, context) {
      state = Reflect.apply(Reflect.get(GlobalDialogs, 'setup'), null, [props, context])
      return () => h('div')
    } })
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount({})
  })

  afterEach(() => app.unmount())

  it('loads only on first open and keeps the component mounted while closing', async () => {
    const source = readFileSync(new URL('./GlobalDialogs.vue', import.meta.url), 'utf8')
    expect(source).toContain("defineAsyncComponent(() => import('../../WorkspaceDrawer.vue'))")
    expect(source).toContain('v-if="workspaceReady && workspaceDrawerOpened"')
    expect(state.workspaceDrawerOpened.value).toBe(false)
    mocks.dialog.workspaceDrawerVisible = true
    expect(state.workspaceDrawerOpened.value).toBe(true)
    mocks.dialog.workspaceDrawerVisible = false
    await nextTick()
    expect(state.workspaceDrawerOpened.value).toBe(true)
    mocks.dialog.workspaceDrawerVisible = true
    expect(state.workspaceDrawerOpened.value).toBe(true)
    props.workspaceReady = false
    expect(mocks.dialog.workspaceDrawerVisible).toBe(false)
  })

  it('handles a permission request before the drawer opens', async () => {
    mocks.dialog.permissionRequest = { request_id: 'request-1' }
    expect(await state.respondPermission(false)).toBe(true)
    expect(mocks.sendPermissionResponse).toHaveBeenCalledWith('request-1', false, false)
    expect(mocks.completePermissionRequest).toHaveBeenCalledWith('request-1')
    expect(state.workspaceDrawerOpened.value).toBe(false)
  })
})
