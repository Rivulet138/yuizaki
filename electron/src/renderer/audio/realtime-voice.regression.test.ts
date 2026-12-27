import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RealtimeVoiceSession } from './realtime-voice'
import { FINALIZATION_GRACE_MS } from './realtime-voice.test-fixtures'

type SessionState = Record<string, unknown>

const stateOf = (session: RealtimeVoiceSession): SessionState =>
  session as unknown as SessionState

const callServerEvent = (session: RealtimeVoiceSession, event: unknown): void => {
  const handler = stateOf(session).handleServerEvent as ((raw: unknown) => void) | undefined
  if (!handler) throw new Error('Realtime voice test handler is unavailable')
  handler.call(session, event)
}

describe('RealtimeVoiceSession turn-taking regressions', () => {
  const originalWindow = (globalThis as unknown as { window?: unknown }).window

  beforeEach(() => {
    vi.useFakeTimers()
    const timerWindow = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    }
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: timerWindow,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: originalWindow,
    })
  })

  it('does not accept transcript deltas from a retired response', () => {
    const session = new RealtimeVoiceSession()
    const state = stateOf(session)
    state.workspaceId = 'workspace-a'
    state.sessionId = 'session-a'
    callServerEvent(session, { type: 'response.output_audio_transcript.delta', response_id: 'response-current' })
    state.assistantDeltaText = ''
    const deltas: string[] = []
    session.on('assistant-delta', ({ delta }) => deltas.push(delta))

    callServerEvent(session, {
      type: 'response.output_audio_transcript.delta',
      response_id: 'response-retired',
      delta: 'late text',
    })

    expect(deltas).toEqual([])
    expect(state.assistantDeltaText).toBe('')
  })

  it('isolates retired server identities after resetting the turn', () => {
    const session = new RealtimeVoiceSession()
    const state = stateOf(session)
    callServerEvent(session, { type: 'response.output_audio_transcript.delta', response_id: 'old-response' })
    callServerEvent(session, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'old-item' })
    const resetTurn = state.resetTurn as () => void
    resetTurn.call(session)
    const assistant = vi.fn()
    const input = vi.fn()
    session.on('assistant-delta', assistant)
    session.on('input-partial', input)

    callServerEvent(session, {
      type: 'response.output_audio_transcript.delta', response_id: 'old-response', delta: 'late',
    })
    callServerEvent(session, {
      type: 'conversation.item.input_audio_transcription.delta', item_id: 'old-item', delta: 'late',
    })
    expect(assistant).not.toHaveBeenCalled()
    expect(input).not.toHaveBeenCalled()

    callServerEvent(session, {
      type: 'response.output_audio_transcript.delta', response_id: 'new-response', delta: 'new',
    })
    callServerEvent(session, {
      type: 'conversation.item.input_audio_transcription.delta', item_id: 'new-item', delta: 'new',
    })
    expect(assistant).toHaveBeenCalledTimes(1)
    expect(input).toHaveBeenCalledTimes(1)
  })

  it('retires mismatched commits after consuming their pending entry', () => {
    const session = new RealtimeVoiceSession()
    const state = stateOf(session)
    state.pendingInputCommits = [
      { generationId: 'old', turnId: 'old', retired: true },
      {
        generationId: state.currentGenerationId,
        turnId: state.currentTurnId,
        requestId: state.currentRequestId,
        interruptionEpoch: state.currentInterruptionEpoch,
      },
    ]
    const input = vi.fn()
    session.on('input-partial', input)

    callServerEvent(session, { type: 'input_audio_buffer.committed', item_id: 'old-item' })
    expect(state.pendingInputCommits).toHaveLength(1)
    expect(state.retiredInputCommits).toHaveLength(1)
    callServerEvent(session, { type: 'input_audio_buffer.committed', item_id: 'current-item' })
    expect(state.pendingInputCommits).toHaveLength(0)
    callServerEvent(session, {
      type: 'conversation.item.input_audio_transcription.delta', item_id: 'old-item', delta: 'late',
    })
    expect(input).not.toHaveBeenCalled()
    callServerEvent(session, {
      type: 'conversation.item.input_audio_transcription.delta', item_id: 'current-item', delta: 'current',
    })
    expect(input).toHaveBeenCalledTimes(1)
  })

  it('accepts continuous commits without pending input and consumes retired acknowledgements in order', () => {
    const session = new RealtimeVoiceSession()
    const state = stateOf(session)
    state.voiceMode = 'continuous'
    callServerEvent(session, { type: 'input_audio_buffer.committed', item_id: 'old-item' })
    const resetTurn = state.resetTurn as () => void
    resetTurn.call(session)
    state.pendingInputCommits = [{ retired: true }]
    callServerEvent(session, { type: 'input_audio_buffer.committed', item_id: 'old-item' })
    expect(state.pendingInputCommits).toHaveLength(0)
    expect(state.retiredInputCommits).toHaveLength(1)

    callServerEvent(session, { type: 'input_audio_buffer.committed', item_id: 'new-item' })
    const input = vi.fn()
    session.on('input-partial', input)
    callServerEvent(session, {
      type: 'conversation.item.input_audio_transcription.delta', item_id: 'other-item', delta: 'wrong',
    })
    expect(input).not.toHaveBeenCalled()
    callServerEvent(session, {
      type: 'conversation.item.input_audio_transcription.delta', item_id: 'new-item', delta: 'new',
    })
    expect(input).toHaveBeenCalledTimes(1)
  })

  it('waits for a late assistant transcript within the finalization grace window', () => {
    const session = new RealtimeVoiceSession()
    const state = stateOf(session)
    state.workspaceId = 'workspace-a'
    state.sessionId = 'session-a'
    callServerEvent(session, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'item-current' })
    callServerEvent(session, { type: 'response.output_audio_transcript.delta', response_id: 'response-current' })
    state.inputTranscript = 'hello'
    state.responseActive = true
    const completed = vi.fn()
    session.on('turn-complete', completed)

    callServerEvent(session, {
      type: 'response.done',
      response_id: 'response-current',
      response: { status: 'completed', output: [] },
    })
    vi.advanceTimersByTime(FINALIZATION_GRACE_MS - 1)
    expect(completed).not.toHaveBeenCalled()

    callServerEvent(session, {
      type: 'response.output_audio_transcript.done',
      response_id: 'response-current',
      transcript: 'world',
    })

    expect(completed).toHaveBeenCalledTimes(1)
    expect(completed.mock.calls[0]?.[0]).toMatchObject({
      userText: 'hello',
      assistantText: 'world',
    })
  })

})
