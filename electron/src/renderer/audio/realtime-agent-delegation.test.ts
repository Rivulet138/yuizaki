import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const requestJsonMock = vi.fn()
vi.mock('@/api/clients/http-client', () => ({ API_ORIGIN: 'http://localhost:8001', requestJson: requestJsonMock }))

describe('Realtime voice agent delegation', () => {
  beforeEach(() => { vi.resetModules(); requestJsonMock.mockReset(); vi.stubGlobal('window', globalThis) })
  afterEach(() => vi.unstubAllGlobals())
  const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve() }
  const setup = async () => {
    const { RealtimeVoiceSession } = await import('./realtime-voice')
    const session = new RealtimeVoiceSession()
    const state = session as unknown as Record<string, any>
    const sent: Array<Record<string, any>> = []
    const jobs: Array<Record<string, any>> = []
    const results: Array<Record<string, any>> = []
    const pending: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void; signal: AbortSignal; body: Record<string, any> }> = []
    Object.assign(state, {
      workspaceId: 'workspace', sessionId: 'session', agentModel: 'agent-model', connectedAt: Date.now(), inputTranscript: 'fallback request',
      agentMcpEnabled: false, agentWebSearchEnabled: true,
      dataChannel: { readyState: 'open', send: (text: string) => sent.push(JSON.parse(text)), close: vi.fn() },
    })
    session.on('companion-event', (event) => jobs.push(event))
    session.on('agent-result', (event) => results.push(event))
    requestJsonMock.mockImplementation((_url, options) => new Promise((resolve, reject) => {
      pending.push({ resolve, reject, signal: options.signal, body: JSON.parse(options.body) })
    }))
    let response = 0
    const complete = (ids: string[], args: unknown = { intent: 'tool', request: '' }) => {
      const id = `response-${++response}`
      state.handleServerEvent({ type: 'response.created', response: { id, metadata: { envelope_version: 1, generation_id: state.currentGenerationId, turn_id: state.currentTurnId, request_id: state.currentRequestId, interruption_epoch: state.currentInterruptionEpoch } } })
      state.handleServerEvent({ type: 'response.done', response: { id, status: 'completed', output: ids.map((callId) => ({
        type: 'function_call', name: 'delegate_to_agent', call_id: callId, arguments: args,
      })) } })
    }
    const reply = (index: number, extra = {}) => pending[index]!.resolve({ choices: [{ message: { content: ' answer ' } }], ...extra })
    return { session, state, sent, jobs, results, pending, complete, reply }
  }
  it('deduplicates calls, runs each batch serially and requests one scoped followup', async () => {
    const h = await setup()
    h.complete(['a', 'b', 'a'])
    expect(h.pending).toHaveLength(1)
    expect(h.pending[0]!.body).toMatchObject({ model: 'agent-model', workspace_id: 'workspace', session_id: 'session', request_id: 'realtime_a', messages: [{ role: 'user', content: 'fallback request' }], mcp_enabled: false, web_search_enabled: true })
    h.reply(0, { action_envelope: { action: 1 }, pet_control: { expression: 'happy' } })
    await flush()
    expect(h.pending).toHaveLength(2)
    expect(h.sent.filter((event) => event.type === 'response.create')).toHaveLength(0)
    h.reply(1)
    await flush()
    expect(h.sent.map((event) => event.type)).toEqual(['conversation.item.create', 'conversation.item.create', 'response.create'])
    expect(h.sent[2]!.response.metadata).toMatchObject({ generation_id: h.state.currentGenerationId, turn_id: h.state.currentTurnId, request_id: h.state.currentRequestId, source: 'yuizaki_agent_delegation' })
    expect(h.results[0]).toMatchObject({ callId: 'a', reply: 'answer', actionEnvelope: { action: 1 }, petControl: { expression: 'happy' } })
    expect(h.jobs.map((job) => [job.status, job.revision])).toEqual([['created', 1], ['completed', 2], ['created', 1], ['completed', 2]])
    h.complete(['a', 'b'])
    expect(h.pending).toHaveLength(2)
    expect(h.session.getStatus()).toBe('responding')
  })
  it('allows independent response batches to run concurrently', async () => {
    const h = await setup()
    h.complete(['a']); h.complete(['b'])
    expect(h.pending).toHaveLength(2)
    h.reply(1); await flush(); h.reply(0); await flush()
    expect(h.results.map((event) => event.callId)).toEqual(['b', 'a'])
    expect(h.sent.filter((event) => event.type === 'response.create')).toHaveLength(2)
  })
  it.each(['operationEpoch', 'workspaceId', 'sessionId', 'currentTurnId', 'currentInterruptionEpoch', 'currentTurnCancelled', 'currentGenerationId', 'generation-reset', 'disconnected'])('discards late results after %s changes', async (field) => {
    const h = await setup()
    h.complete(['a'])
    if (field === 'generation-reset') h.state.resetTurn()
    else if (field === 'disconnected') h.state.connectedAt = 0
    else if (field === 'currentTurnCancelled') h.state[field] = true
    else h.state[field] = typeof h.state[field] === 'number' ? h.state[field] + 1 : 'replaced'
    h.reply(0, { action_envelope: { stale: true } }); await flush()
    expect(h.results).toEqual([]); expect(h.sent).toEqual([])
    expect(h.state.delegatedActionEnvelope).toBeUndefined()
    expect(h.jobs.map((job) => job.status)).toEqual(['created'])
  })
  it('aborts pending jobs on interruption and suppresses late resolution', async () => {
    const h = await setup()
    h.complete(['a', 'b']); h.session.interrupt()
    expect(h.pending[0]!.signal.aborted).toBe(true)
    expect(h.jobs.map((job) => [job.status, job.revision])).toEqual([['created', 1], ['cancelled', 2]])
    h.reply(0); await flush()
    expect(h.results).toEqual([]); expect(h.pending).toHaveLength(1)
    expect(h.sent.some((event) => event.type === 'conversation.item.create')).toBe(false)
    h.session.close()
  })
  it.each(['invalid arguments', 'missing model', 'empty response', 'request failure'])('returns failed output and follows up for %s', async (failure) => {
    const h = await setup()
    if (failure === 'missing model') h.state.agentModel = ''
    h.complete(['a'], failure === 'invalid arguments' ? '{' : { intent: 'tool', request: 'request' })
    if (failure === 'empty response') h.pending[0]!.resolve({ choices: [] })
    if (failure === 'request failure') h.pending[0]!.reject(new Error('request failed'))
    await flush()
    expect(h.jobs.map((job) => [job.status, job.revision])).toEqual([['created', 1], ['failed', 2]])
    expect(JSON.parse(h.sent[0]!.item.output)).toMatchObject({ ok: false, error: expect.any(String) })
    expect(h.sent[1]!.type).toBe('response.create'); expect(h.results).toEqual([])
  })
})


