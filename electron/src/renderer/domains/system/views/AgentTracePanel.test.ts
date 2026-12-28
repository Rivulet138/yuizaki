import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, nextTick, ref, ssrContextKey, type Ref } from 'vue'
import type { CompanionEventEnvelope } from '../../../../shared/companion-event'
import AgentTracePanel from './AgentTracePanel.vue'
import { ElMessage } from 'element-plus'
import { SocketEvents } from '../../../../shared/runtimeProtocol'

vi.mock('element-plus/es/components/alert/style/css', () => ({}))
vi.mock('element-plus/es/components/empty/style/css', () => ({}))
vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/switch/style/css', () => ({}))
vi.mock('element-plus/es/components/input/style/css', () => ({}))
vi.mock('element-plus/es/components/select/style/css', () => ({}))
vi.mock('element-plus/es/components/option/style/css', () => ({}))
vi.mock('element-plus/es/components/input-number/style/css', () => ({}))
vi.mock('element-plus/es/components/tag/style/css', () => ({}))
vi.mock('element-plus/es/components/progress/style/css', () => ({}))
vi.mock('element-plus/es/components/form/style/css', () => ({}))
vi.mock('element-plus/es/components/form-item/style/css', () => ({}))

const mocks = vi.hoisted(() => ({
  sendInterrupt: vi.fn(), load: vi.fn(async () => undefined), removeSchedule: vi.fn(),
  loadSchedules: vi.fn(async () => undefined), loadAgentTrace: vi.fn(async () => undefined),
  loadExperienceMetrics: vi.fn(async () => undefined),
  on: vi.fn(), off: vi.fn(),
}))
vi.mock('@/net/socketClient', async () => ({
  ...await import('../../../../shared/runtimeProtocol'),
  getSocketClient: () => ({ sendInterrupt: mocks.sendInterrupt, on: mocks.on, off: mocks.off }),
}))
vi.mock('../composables/useSystemDomain', () => ({ useSystemDomain: () => ({
  companionRuntime: ref({ jobs: { events: [] } }), loadCompanionRuntime: mocks.load,
  loadSchedules: mocks.loadSchedules, loadAgentTrace: mocks.loadAgentTrace, loadExperienceMetrics: mocks.loadExperienceMetrics,
  schedules: ref([]), removeSchedule: mocks.removeSchedule,
}) }))
vi.mock('@/shared/components/feedback/AsyncState.vue', () => ({ default: {} }))
vi.mock('@/shared/components/panel/PanelShell.vue', () => ({ default: {} }))
vi.mock('@/api/client', () => ({ systemClient: {} }))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('element-plus', () => ({ ElMessage: { warning: vi.fn(), success: vi.fn() }, ElMessageBox: { confirm: vi.fn().mockResolvedValue('confirm') } }))
const routeView = ref<string>()
vi.mock('vue-router', () => ({
  useRoute: () => ({ name: 'agent-trace', params: { workspaceId: 'default' }, query: { get view() { return routeView.value } } }),
  useRouter: () => ({
    push: async (target: { query: { view: string } }) => { routeView.value = target.query.view },
  }),
}))

interface TraceState {
  activeTraceView: Ref<string>
  selectTraceView: (view: string) => Promise<unknown> | undefined
  removeScheduleItem: (id: string) => Promise<void>
  removingScheduleIds: Ref<Set<string>>
  cancelCompanionJob: (job: CompanionEventEnvelope) => Promise<void>
  toolCancellationLabel: (jobId: string) => string | null
}
const job: CompanionEventEnvelope = {
  version: 1, type: 'AgentJobRunning', status: 'running', source: 'builtin',
  jobId: 'job', requestId: 'request', sessionId: 'session', workspaceId: 'workspace',
  turnId: 'turn', runId: 'run', revision: 1, interruptionEpoch: 0, timestamp: 1,
  data: { tool: 'shell' },
}
const renderer = createRenderer<object, object>({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText() {}, setElementText() {}, patchProp() {}, insert() {}, remove() {},
  parentNode: () => null, nextSibling: () => null,
})

describe('trace tool cancellation acknowledgement', () => {
  let state: TraceState
  let app: ReturnType<typeof renderer.createApp>
  let jobEvents: EventTarget
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    routeView.value = undefined
    mocks.sendInterrupt.mockReturnValue({ status: 'accepted' })
    jobEvents = new EventTarget()
    vi.stubGlobal('window', jobEvents)
    // Mount the production setup to exercise the actual socket and window event subscriptions.
    app = renderer.createApp({ setup(props, context) {
      state = Reflect.apply(Reflect.get(AgentTracePanel, 'setup'), null, [props, context]) as TraceState
      return () => null
    } })
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount({})
  })
  afterEach(() => {
    app.unmount()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  it('opens schedules from its deep link and restores the default jobs view without a valid view', async () => {
    expect(state.activeTraceView.value).toBe('jobs')
    await nextTick()
    expect(mocks.loadAgentTrace).toHaveBeenCalledOnce()
    expect(mocks.loadSchedules).not.toHaveBeenCalled()
    expect(mocks.loadExperienceMetrics).not.toHaveBeenCalled()
    await state.selectTraceView('schedules')
    await nextTick()
    expect(routeView.value).toBe('schedules')
    expect(state.activeTraceView.value).toBe('schedules')
    expect(mocks.loadSchedules).toHaveBeenCalledOnce()
    expect(mocks.loadAgentTrace).toHaveBeenCalledOnce()
    expect(mocks.loadExperienceMetrics).not.toHaveBeenCalled()
    routeView.value = 'traces'
    await nextTick()
    expect(state.activeTraceView.value).toBe('traces')
    routeView.value = 'typo'
    await nextTick()
    expect(state.activeTraceView.value).toBe('jobs')
  })
  it.each([null, { ok: false }, { ok: true }])('only acknowledges confirmed schedule deletion: %j', async (result) => {
    mocks.removeSchedule.mockResolvedValue(result)
    await state.removeScheduleItem('task')
    expect(ElMessage.success).toHaveBeenCalledTimes(result?.ok ? 1 : 0)
    expect(state.removingScheduleIds.value.size).toBe(0)
  })

  const phase = () => state.toolCancellationLabel(job.jobId)?.replace('trace.cancel.', '')
  const ack = (data: unknown) => {
    const handler = mocks.on.mock.calls.find(([event]) => event === SocketEvents.INTERRUPT_ACK)?.[1]
    expect(handler).toBeTypeOf('function')
    handler(data)
  }
  const terminal = (detail: CompanionEventEnvelope) => jobEvents.dispatchEvent(new CustomEvent('companion:job', { detail }))

  it.each(['offline', 'rejected'])('does not claim a cancellation was sent when %s', async (status) => {
    mocks.sendInterrupt.mockReturnValue({ status })
    await state.cancelCompanionJob(job)
    expect(phase()).toBe(status)
  })

  it('requires the matching ACK and a newer terminal event for the exact job identity', async () => {
    await state.cancelCompanionJob(job)
    expect(phase()).toBe('waitingAck')
    ack({ request_id: job.requestId, session_id: 'other', hit_active_tool: true })
    expect(phase()).toBe('waitingAck')
    ack({ request_id: job.requestId, session_id: job.sessionId, hit_active_tool: true })
    expect(phase()).toBe('waitingTerminal')
    terminal({ ...job, type: 'AgentJobCancelled', revision: 2, status: 'cancelled', workspaceId: 'other' })
    expect(phase()).toBe('waitingTerminal')
    terminal({ ...job, type: 'AgentJobCompleted', revision: 2, status: 'completed' })
    expect(phase()).toBe('completed')
  })

  it('reports an unknown outcome when no ACK or terminal event arrives', async () => {
    await state.cancelCompanionJob(job)
    await vi.advanceTimersByTimeAsync(15000)
    expect(phase()).toBe('unknown')
  })
})
