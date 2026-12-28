vi.mock('element-plus/es/components/tag/style/css', () => ({}))
vi.mock('element-plus/es/components/card/style/css', () => ({}))
vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/alert/style/css', () => ({}))
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import DeployPanel from './DeployPanel.vue'
import { systemClient, summaryClient } from '@/api/client'
import { requestJson, resolveBackendUrl } from '@/api/clients/http-client'
import { ElMessage } from 'element-plus'
import { useSystemStore } from '@/stores/systemStore'
import { getOnboardingApi } from '@/domains/onboarding/onboardingApi'

vi.mock('vue', async (original) => ({
  ...await original<typeof import('vue')>(), useSSRContext: () => ({ modules: new Set() }),
  onMounted: vi.fn(), onActivated: vi.fn(), onDeactivated: vi.fn(), onBeforeUnmount: vi.fn(),
}))
vi.mock('element-plus', async (original) => ({ ...await original<typeof import('element-plus')>(),
  ElMessage: { success: vi.fn(), error: vi.fn(), info: vi.fn() }, ElMessageBox: { confirm: vi.fn().mockResolvedValue('confirm') },
}))
vi.mock('@/shared/components/panel/PanelShell.vue', () => ({ default: {} }))
vi.mock('@/i18n', () => ({ t: (key: string, params?: Record<string, unknown>) => params ? `${key}: ${Object.values(params).join(' ')}` : key }))
vi.mock('@/api/client', () => ({ systemClient: {
  stopPython: vi.fn(), openExternal: vi.fn(), controlHealth: vi.fn(), pythonHealth: vi.fn(),
}, summaryClient: { getReadiness: vi.fn() } }))
vi.mock('@/domains/onboarding/onboardingApi', () => {
  const api = { startBackend: vi.fn(), snapshot: vi.fn(), cancelBackend: vi.fn(), cancelRun: vi.fn() }
  return { getOnboardingApi: () => api }
})
vi.mock('@/api/clients/http-client', () => ({ CONTROL_ORIGIN: 'http://localhost:48001', requestJson: vi.fn(), resolveBackendUrl: vi.fn() }))
let scope: EffectScope
let state: any
beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  vi.stubGlobal('window', { petApi: { python: { stop: vi.fn() } } })
  vi.stubGlobal('navigator', { userAgent: 'Windows' })
  vi.mocked(requestJson).mockResolvedValue({ status: 'healthy', healthy: true })
  vi.mocked(systemClient.controlHealth).mockResolvedValue({ status: 'ok' })
  vi.mocked(systemClient.pythonHealth).mockResolvedValue({ status: 'ok' })
  vi.mocked(summaryClient.getReadiness).mockResolvedValue({ ready: true } as any)
  scope = effectScope()
  state = scope.run(() => (DeployPanel as any).setup({}, { expose: vi.fn(), emit: vi.fn() }))
})
afterEach(() => { scope.stop(); vi.unstubAllGlobals() })

describe('deploy action feedback', () => {
  it('distinguishes an unavailable readiness check from a confirmed not-ready service', async () => {
    vi.mocked(summaryClient.getReadiness).mockRejectedValueOnce(new Error('readiness timed out'))
    await state.refreshAll()
    expect(summaryClient.getReadiness).not.toHaveBeenCalled()
    await state.checkReadiness()
    expect(state.health.value.healthy).toBe(true)
    expect(state.readiness.checked).toBe(false)
    expect(state.readiness.error).toBe('deploy.readinessFailed')

    vi.mocked(summaryClient.getReadiness).mockResolvedValueOnce({ ready: false } as any)
    await state.checkReadiness()
    expect(state.readiness.checked).toBe(true)
    expect(state.readiness.ready).toBe(false)
    expect(state.readiness.error).toBe('')
  })

  it.each(['start', 'stop'] as const)('keeps %s failure visible after automatic successful health refresh', async (action) => {
    if (action === 'start') vi.mocked(getOnboardingApi().startBackend).mockResolvedValue({ probes: [{ id: 'backend.service', status: 'failed', message: 'process refused' }] } as any)
    else vi.mocked(systemClient.stopPython).mockResolvedValue({ success: false, error: 'process refused' })
    await (action === 'start' ? state.startPython() : state.stopPython())
    expect(state.actionError.value).toBe(`deploy.${action}Retry`)
    expect(state.actionDetail.value).toBe('process refused')
    expect(state.health.value.healthy).toBe(true)
    expect(state.refreshing.value).toBe(false)
  })

  it('keeps an unrecognized dependency status distinct from a pending or failed check', () => {
    expect(state.dependencyHealthLabel('healthy')).toBe('deploy.normal')
    expect(state.dependencyHealthLabel('unavailable')).toBe('deploy.checkFailed')
    expect(state.dependencyHealthLabel('unexpected')).toBe('deploy.unknownStatus')
  })

  it('cancels a canonical startup without treating cancellation as a failure', async () => {
    const api = getOnboardingApi()
    let finish!: (result: any) => void
    vi.mocked(api.startBackend).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    vi.mocked(api.snapshot).mockResolvedValueOnce({ operation: 'backend_start' } as any)
    vi.mocked(api.cancelBackend).mockResolvedValueOnce({} as any)
    const starting = state.startPython()
    await state.cancelStart()
    expect(api.startBackend).toHaveBeenCalledWith({ checkTextReadiness: false })
    expect(api.cancelBackend).toHaveBeenCalledOnce()
    finish({ probes: [{ id: 'backend.service', status: 'cancelled' }] })
    await starting
    expect(state.actionError.value).toBe('')
    expect(ElMessage.error).not.toHaveBeenCalled()
  })

  it('updates the application store after stop without accepting a pre-stop health reply', async () => {
    let reportOldHealth!: (value: unknown) => void
    vi.mocked(systemClient.pythonHealth).mockImplementationOnce(() =>
      new Promise(resolve => { reportOldHealth = resolve }),
    ).mockRejectedValueOnce(new Error('offline'))
    const store = useSystemStore()
    const older = store.refreshServiceStatus()
    vi.mocked(systemClient.stopPython).mockResolvedValue({ success: true })
    await state.stopPython()
    expect(store.statusChecked).toBe(true)
    expect(store.controlRunning).toBe(true)
    expect(store.pythonRunning).toBe(false)
    expect(state.health.value.healthy).toBe(false)
    expect(summaryClient.getReadiness).not.toHaveBeenCalled()
    reportOldHealth({ status: 'ok' })
    await older
    expect(store.pythonRunning).toBe(false)
    expect(state.health.value.healthy).toBe(false)
  })

  it('handles backend URL resolution failure when opening docs', async () => {
    vi.mocked(resolveBackendUrl).mockRejectedValue(new Error('backend not discoverable'))
    await expect(state.openDocs()).resolves.toBeUndefined()
    expect(ElMessage.info).toHaveBeenCalled()
    expect(systemClient.openExternal).not.toHaveBeenCalled()
  })
})
