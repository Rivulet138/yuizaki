import { createRenderer, getCurrentInstance, h, nextTick, reactive, ssrContextKey } from 'vue'
import { expect, it, vi } from 'vitest'
import { createFailClosedProactiveSettings, type ProactiveFeedbackSummary, type ProactiveOpportunityIdentity } from '@/../shared/proactive'
import ProactiveSettingsSection from './ProactiveSettingsSection.vue'
import { useProactiveControls } from '../composables/useProactiveControls'

const mocks = vi.hoisted(() => ({
  workspaceId: 'A',
  feedbackOpportunity: vi.fn<(workspaceId: string) => Promise<ProactiveOpportunityIdentity | null>>(),
  feedbackSummary: vi.fn(async (workspaceId: string): Promise<ProactiveFeedbackSummary> => ({
    schemaVersion: 'yuizaki.proactive-feedback-summary.v1', workspaceId, sourceKind: null,
    counts: {}, total: 0, behavioralTotal: 0, acceptanceRate: null, categoryPreferenceScores: {},
  })),
  feedback: vi.fn(),
  error: vi.fn(),
}))
vi.mock('@/stores/workspaceStore', () => ({ useWorkspaceStore: () => ({
  get activeWorkspaceId() { return mocks.workspaceId },
}) }))
vi.mock('@/api/client', () => ({ proactiveClient: {
  feedbackOpportunity: mocks.feedbackOpportunity,
  feedbackSummary: mocks.feedbackSummary,
  feedback: mocks.feedback,
  settings: async (workspaceId: string) => ({ ...createFailClosedProactiveSettings(), workspaceId }),
  frames: async () => [],
  deleteFrame: async () => ({ ok: true }),
  rebuildFrames: async (_limit: number, workspaceId: string) => ({ workspaceId }),
} }))
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('element-plus', () => ({ ElIcon: {}, ElMessage: { error: mocks.error, success: vi.fn() } }))
vi.mock('element-plus/es/components/icon/style/css', () => ({}))

const renderer = createRenderer<object, object>({
  createElement: () => ({}), createComment: () => ({}), createText: () => ({}),
  insert() {}, remove() {}, patchProp() {}, setText() {}, setElementText() {},
  parentNode: () => null, nextSibling: () => null,
})

type Section = {
  opportunity: ProactiveOpportunityIdentity | null
  opportunityStatus: string
  retryOpportunity: () => void
  toggleAdvanced: (event: { currentTarget: { open: boolean } }) => void
  sendFeedback: (kind: 'useful') => Promise<void>
}

const mountSection = (props: { visible: boolean; workspaceId: string }) => {
  let section!: Section
  const hosted = { ...ProactiveSettingsSection, render() {
    section = Reflect.get(getCurrentInstance()!, 'setupState')
    return h('div')
  } }
  const app = renderer.createApp({ render: () => h(hosted, { ...props }) })
  app.provide(ssrContextKey, { modules: new Set() })
  app.mount({})
  return { app, section }
}

it('clears stale workspace targets and surfaces a rejected submission in the open drawer', async () => {
  mocks.workspaceId = 'A'
  mocks.feedbackOpportunity.mockReset()
  const props = reactive({ visible: true, workspaceId: 'A' })
  const target: ProactiveOpportunityIdentity = {
    jobId: 'job-b', requestId: 'request-b', sourceKind: 'completed_turn_followup',
    sourceId: 'source-b', triggerReason: 'completed_turn_followup',
    frameId: 'frame-b', expiresAt: Date.now() / 1000 + 60,
  }
  const oldRead = Promise.withResolvers<ProactiveOpportunityIdentity>()
  mocks.feedbackOpportunity.mockReturnValueOnce(oldRead.promise).mockResolvedValueOnce(target)
    .mockRejectedValueOnce(new Error('lookup failed'))
  mocks.feedback.mockRejectedValueOnce(new Error('submit failed'))
  const { app, section } = mountSection(props)
  try {
    mocks.workspaceId = 'B'
    props.workspaceId = 'B'
    await nextTick()
    expect(mocks.feedbackOpportunity.mock.calls).toEqual([['A'], ['B']])
    expect(section.opportunity).toEqual(target)
    oldRead.resolve({ ...target, jobId: 'job-a' })
    await nextTick()
    expect(section.opportunity).toEqual(target)

    await section.sendFeedback('useful')
    expect(mocks.feedback).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'job-b' }), 'B')
    expect(mocks.error).toHaveBeenCalledWith('proactive.feedback.failed')
    expect(section.opportunity).toBeNull()

    expect(section.opportunityStatus).toBe('error')
    mocks.feedbackOpportunity.mockResolvedValueOnce(null)
    section.retryOpportunity()
    expect(section.opportunityStatus).toBe('loading')
    await nextTick()
    expect(mocks.feedbackOpportunity).toHaveBeenLastCalledWith('B')
    expect(section.opportunityStatus).toBe('empty')

    mocks.feedbackOpportunity.mockResolvedValueOnce(target)
    useProactiveControls().feedbackDeliveryRevision.value += 1
    await nextTick()
    expect(section.opportunity).toEqual(target)
    props.visible = false
    await nextTick()
    expect(section.opportunity).toBeNull()
  } finally {
    app.unmount()
  }
})

it('reads feedback statistics only while advanced settings are open and refreshes after related writes', async () => {
  mocks.workspaceId = 'A'
  mocks.feedbackOpportunity.mockReset().mockResolvedValue(null)
  mocks.feedbackSummary.mockClear()
  mocks.feedback.mockResolvedValue({ ok: true })
  const props = reactive({ visible: true, workspaceId: 'A' })
  const { app, section } = mountSection(props)
  const controls = useProactiveControls()
  const target: ProactiveOpportunityIdentity = {
    jobId: 'job', requestId: 'request', sourceKind: 'completed_turn_followup',
    sourceId: 'source', triggerReason: 'completed_turn_followup',
    frameId: 'frame', expiresAt: Date.now() / 1000 + 60,
  }
  try {
    await nextTick()
    await controls.submitFeedback(target, 'useful', 'A')
    expect(mocks.feedbackSummary).not.toHaveBeenCalled()

    section.toggleAdvanced({ currentTarget: { open: true } })
    await nextTick()
    expect(mocks.feedbackSummary.mock.calls).toEqual([['A']])
    await controls.load()
    expect(mocks.feedbackSummary).toHaveBeenCalledTimes(1)

    await controls.submitFeedback(target, 'never_source', 'A')
    await controls.deleteFrame('frame')
    await controls.rebuildFrames()
    expect(mocks.feedbackSummary).toHaveBeenCalledTimes(4)

    section.toggleAdvanced({ currentTarget: { open: false } })
    await controls.submitFeedback(target, 'useful', 'A')
    expect(mocks.feedbackSummary).toHaveBeenCalledTimes(4)

    section.toggleAdvanced({ currentTarget: { open: true } })
    await nextTick()
    mocks.workspaceId = 'B'
    props.workspaceId = 'B'
    await nextTick()
    expect(mocks.feedbackSummary.mock.calls.slice(4)).toEqual([['A'], ['B']])
    props.visible = false
    await nextTick()
    await controls.submitFeedback(target, 'useful', 'B')
    expect(mocks.feedbackSummary).toHaveBeenCalledTimes(6)
  } finally {
    app.unmount()
  }
})
