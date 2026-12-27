import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { panelDeclarations } from '../tests/panel-script.mjs'
import { useToolPanelStreamData } from '../composables/useToolPanelStreamData'
import { useStreamControls } from '../composables/useStreamControls'
import { useStreamExecution } from '../composables/useStreamExecution'
import { useToolPanelRequests } from '../composables/useToolPanelRequests'

const api = vi.hoisted(() => ({ obsProfiles: vi.fn(), executeStream: vi.fn(), streamAction: vi.fn() }))
vi.mock('@/api/client', () => ({ systemClient: api }))

const loaders = [
  ['loadStream', 'stream', 'loadingStream', { state: 'disconnected' }],
  ['loadStreamEvents', 'streamEvents', 'loadingStreamEvents', { events: [] }],
  ['loadStreamDrafts', 'streamDrafts', 'loadingStreamDrafts', { drafts: [] }],
  ['loadStreamActions', 'streamActions', 'loadingStreamActions', { ok: true, actions: [], unresolvedRequestIds: [] }],
] as const

describe('tool list request ownership', () => {
  it.each(loaders)('%s retains the latest request loading state', async (name, endpoint, flag, response) => {
    const pending: Array<(value: unknown) => void> = []
    const loading = ref(false)
    const env = {
      ref,
      systemClient: { [endpoint]: vi.fn(() => new Promise(resolve => pending.push(resolve))) },
      [flag]: loading, streamLoadError: ref(''), streamSnapshot: ref(null),
      loadingStreamTakeover: ref(false), resolvingStreamAction: ref(false), streamTakeoverEnabled: ref(false),
      streamDraftsInitialized: true, streamEvents: ref([]), streamDrafts: ref([]),
      streamActionsLoaded: ref(false), streamActions: ref([]), uncertainStreamRequest: ref(''),
      obsProfiles: ref([]), obsCurrentProfile: ref(''), obsProfileDraft: ref(''),
      listSucceeded: vi.fn(), listFailed: vi.fn(), describeFailure: (error: Error) => error.message,
      ElMessage: { warning: vi.fn(), error: vi.fn() }, t: (key: string) => key,
    }
    const requestState = useToolPanelRequests()
    env.beginListRead = requestState.beginListRead
    let load: () => Promise<void>
    if (name === "loadStream") {
      const compiled = panelDeclarations(new URL('../composables/useToolPanelStream.ts', import.meta.url), [name])
      load = new Function(...Object.keys(env), `${compiled}; return ${name}`)(...Object.values(env))
    } else {
      ;(api as Record<string, ReturnType<typeof vi.fn>>)[endpoint] = vi.fn(() => new Promise(resolve => pending.push(resolve)))
      const loaders = useToolPanelStreamData({
        requests: requestState,
        state: env as any,
        streamEventId: () => "",
      })
      load = loaders[name]
    }
    const old = load()
    const latest = load()
    pending[0]!(response)
    await old
    expect(loading.value).toBe(true)
    pending[1]!(response)
    await latest
    expect(loading.value).toBe(false)
    expect(env.listFailed).not.toHaveBeenCalled()
  })
})


describe('OBS profile request ownership', () => {
  it('keeps the latest request loading state until the current response settles', async () => {
    const pending: Array<(value: unknown) => void> = []
    api.obsProfiles.mockImplementation(() => new Promise(resolve => pending.push(resolve)))
    let sequence = 0
    const loading = ref(false)
    const controls = useStreamControls({
      state: {
        actionResult: ref(''), obsEndpoint: ref(''), obsPassword: ref(''), obsAllowRemote: ref(false),
        obsProfileDraft: ref(''), configuringObs: ref(false), obsProfiles: ref([]), obsCurrentProfile: ref(''),
        loadingObsProfiles: loading, streamLoadError: ref(''), moderationLoading: ref(false),
        moderationEnabled: ref(true), moderationTerms: ref(''), moderationSlowModeSeconds: ref(0),
        moderationMaxMessagesPerMinute: ref(30),
      },
      beginListRead: () => {
        const current = ++sequence
        return () => current === sequence
      },
      listSucceeded: vi.fn(), listFailed: vi.fn(),
      loadStream: vi.fn(), probeStream: vi.fn(), previewStream: vi.fn(),
      translate: (key) => key,
      notify: { warning: vi.fn(), success: vi.fn(), error: vi.fn() },
    })

    const previous = controls.loadObsProfiles()
    const current = controls.loadObsProfiles()
    pending[0]!({ ok: true, profiles: [] })
    await previous
    expect(loading.value).toBe(true)
    pending[1]!({ ok: true, profiles: [] })
    await current
    expect(loading.value).toBe(false)
  })
})


describe('stream execution recovery', () => {
  it('retains the request identity when the execute response is lost', async () => {
    api.executeStream.mockRejectedValueOnce(new Error('connection lost'))
    api.streamAction.mockResolvedValueOnce({
      ok: true, requestId: 'request-1', terminal: false, found: true, reason: 'in_flight',
    })
    const request = ref('')
    const execution = ref(null)
    const controls = useStreamExecution({
      state: {
        actionResult: ref(''), snapshot: ref(null), execution, pending: ref({
          requestId: 'request-1', action: 'stream.chat_send', params: { text: 'hello' },
        }), uncertainRequest: request, uncertainAction: ref(null), resolving: ref(false), querying: ref(false),
        loading: ref(false), actionsLoaded: ref(true), takeoverEnabled: ref(false), previewing: ref(''),
      },
      pageGeneration: () => 1, pageIsActive: () => true, canUseHostHttp: () => true,
      listSucceeded: vi.fn(), listFailed: vi.fn(),
      loadStream: vi.fn(), loadStreamActions: vi.fn(), loadStreamDrafts: vi.fn(),
      loadStreamEvents: vi.fn(), loadStreamDraftConsumer: vi.fn(),
      translate: (key) => key, streamActionLabel: (action) => action, streamRiskLabel: (risk) => risk || '',
      confirm: vi.fn(), notify: { warning: vi.fn(), success: vi.fn(), error: vi.fn() },
    })

    await controls.confirmStreamExecution()
    expect(request.value).toBe('request-1')
    expect(execution.value).toMatchObject({ outcome: 'unknown_effect', externalSideEffects: true })
  })
})
