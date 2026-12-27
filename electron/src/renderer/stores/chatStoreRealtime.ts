import { API_ORIGIN, requestJson } from '@/api/clients/http-client'
import { getCompanionInterruptionEpoch, publishCompanionRuntimeEvent } from '@/app/runtime/companionRuntime'
import { normalizeActionEnvelope, readTraceMetadata, type ChatHistoryRecord } from './chatStoreProjection'
import { isRecord, readGenerationEnvelope, readMessageId, readNumber, readString } from './chatStoreEventPayload'
import { createGenerationId, createRequestId, createTurnId, type createChatSessionRuntime } from './chatStoreSession'
import type { ChatStoreState, VoiceLatencySnapshot } from './chatStore'

type RealtimeTurnRecord = {
  turnId: string
  userText: string
  assistantText: string
  model: string
  workspaceId: string
  sessionId: string
  interruptionEpoch: number
  generationId: string
  requestId: string
  actionEnvelope?: unknown
}
type RealtimeTranscriptResponse = {
  status: string
  user_message?: ChatHistoryRecord
  assistant_message?: ChatHistoryRecord
}

const normalizeLatencySnapshot = (value: unknown): VoiceLatencySnapshot | null => {
  if (!isRecord(value)) return null
  const kind = readString(value, 'kind')
  if (!kind || !isRecord(value.stages)) return null
  const stages: Record<string, number> = {}
  for (const [key, stageValue] of Object.entries(value.stages)) {
    const parsed = typeof stageValue === 'number' ? stageValue : Number(stageValue)
    if (Number.isFinite(parsed)) stages[key] = parsed
  }
  return {
    kind,
    stages,
    totalMs: readNumber(value, 'total_ms') ?? Math.max(0, ...Object.values(stages)),
    updatedAt: new Date().toISOString(),
  }
}

export const createChatRealtime = (
  state: ChatStoreState,
  { ensureSessionRuntime }: ReturnType<typeof createChatSessionRuntime>,
  isPetLinkEnabled: () => boolean,
) => {
  let currentRealtimeRuntimeRequest: { requestId: string; interruptionEpoch: number; generationId: string; turnId: string } | null = null

  const applyRealtimeInputPartial = (text: string) => {
    state.asrPartialText = text.trim()
    state.lastError = null
  }

  const applyRealtimeAssistantDelta = (text: string) => {
    state.currentText = text
    state.asrPartialText = ''
    state.isGenerating = true
    state.lastError = null
  }

  const setRealtimeRecording = (
    recording: boolean,
    identity?: { requestId: string; interruptionEpoch: number; generationId: string; turnId: string },
  ) => {
    state.isRecording = recording
    if (recording) {
      currentRealtimeRuntimeRequest = identity ?? {
        requestId: `realtime_${createRequestId()}`,
        interruptionEpoch: getCompanionInterruptionEpoch(),
        generationId: createGenerationId(),
        turnId: createTurnId(),
      }
      state.asrPartialText = ''
      state.currentText = ''
      state.lastError = null
    }
  }

  const setRealtimePlayback = (playing: boolean) => {
    state.isSpeaking = playing
    state.isTTSPlaying = playing
    if (isPetLinkEnabled()) {
      void publishCompanionRuntimeEvent({
        source: 'chat',
        activity: playing ? 'speaking' : 'idle',
        requestId: currentRealtimeRuntimeRequest?.requestId,
        interruptionEpoch: currentRealtimeRuntimeRequest?.interruptionEpoch,
      })
    }
  }

  const completeRealtimeTurn = async (turn: RealtimeTurnRecord) => {
    const userText = turn.userText.trim()
    const assistantText = turn.assistantText.trim()
    if (!userText || !assistantText) return
    const currentRealtime = currentRealtimeRuntimeRequest

    const timestamp = new Date().toISOString()
    const isCurrentSession = turn.workspaceId === state.currentWorkspaceId
      && turn.sessionId === state.currentSessionId
    if (!turn.turnId || !turn.generationId || !turn.requestId) return
    if (isCurrentSession && (!currentRealtime
      || currentRealtime.interruptionEpoch !== turn.interruptionEpoch
      || currentRealtime.generationId !== turn.generationId
      || currentRealtime.requestId !== turn.requestId)) return
    const envelope = normalizeActionEnvelope(turn.actionEnvelope)
    const traces = readTraceMetadata(turn.actionEnvelope)
    let userIndex = -1
    let assistantIndex = -1
    if (isCurrentSession) {
      userIndex = state.messages.push({ role: 'user', content: userText, timestamp }) - 1
      assistantIndex = state.messages.push({ role: 'assistant', content: assistantText, timestamp }) - 1
      const localAssistant = state.messages[assistantIndex]
      if (localAssistant && traces) Object.assign(localAssistant, traces)
      state.lastAgentEnvelope = envelope
      if (envelope) {
        state.agentEnvelopeTimeline.unshift({ received_at: timestamp, ...envelope })
        state.agentEnvelopeTimeline = state.agentEnvelopeTimeline.slice(0, 10)
        window.dispatchEvent(new CustomEvent('pet:agent-result', { detail: envelope }))
      }
      state.currentText = ''
      state.asrPartialText = ''
      state.isGenerating = false
      state.lastError = null
      if (isPetLinkEnabled()) {
        void publishCompanionRuntimeEvent({
          source: 'chat',
          activity: 'idle',
          durationMs: 800,
          requestId: currentRealtimeRuntimeRequest?.requestId,
          interruptionEpoch: currentRealtimeRuntimeRequest?.interruptionEpoch,
        })
      }
    } else {
      const runtime = ensureSessionRuntime(turn.sessionId, turn.workspaceId)
      runtime.unread = true
    }

    // Keep references to the originating messages across session/history changes.
    const userMessage = userIndex >= 0 ? state.messages[userIndex] : undefined
    const assistantMessage = assistantIndex >= 0 ? state.messages[assistantIndex] : undefined
    try {
      const saved = await requestJson<RealtimeTranscriptResponse>(`${API_ORIGIN}/api/realtime/transcript`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: turn.workspaceId,
          session_id: turn.sessionId,
          turn_id: turn.turnId,
          user_text: userText,
          assistant_text: assistantText,
          tool_trace: traces?.tool_trace,
          memory_trace: traces?.memory_trace,
        }),
      })
      const userMessageId = readMessageId(saved.user_message, 'id')
      const assistantMessageId = readMessageId(saved.assistant_message, 'id')
      if (userMessage && userMessageId !== undefined) {
        userMessage.id = userMessageId
        userMessage.timestamp = saved.user_message?.timestamp || userMessage.timestamp
      }
      if (assistantMessage && assistantMessageId !== undefined) {
        assistantMessage.id = assistantMessageId
        assistantMessage.timestamp = saved.assistant_message?.timestamp || assistantMessage.timestamp
      }
    } catch (error) {
      console.warn('[ChatStore] failed to persist realtime transcript:', error)
    }
  }

  const setRealtimeError = (message: string) => {
    state.lastError = message
    state.realtimeStatus = 'error'
    state.isGenerating = false
    state.currentText = ''
    state.asrPartialText = ''
    setRealtimeRecording(false)
    setRealtimePlayback(false)
  }

  const setRealtimeStatus = (status: ChatStoreState['realtimeStatus']) => {
    state.realtimeStatus = status
  }

  const handleAsrPartial = (data: unknown) => {
    if (!readGenerationEnvelope(data) || readString(data, 'session_id') !== state.currentSessionId) return
    state.asrPartialText = readString(data, 'text')
    state.lastError = null
  }

  const handleLatency = (data: unknown) => {
    const snapshot = normalizeLatencySnapshot(data)
    if (!snapshot) return
    if (snapshot.kind === 'asr') state.voiceLatency.asr = snapshot
    if (snapshot.kind === 'generation') state.voiceLatency.generation = snapshot
  }

  const resetRealtimeRecording = () => {
    currentRealtimeRuntimeRequest = null
    state.isRecording = false
  }

  return {
    applyRealtimeInputPartial,
    applyRealtimeAssistantDelta,
    setRealtimeRecording,
    setRealtimePlayback,
    completeRealtimeTurn,
    getCurrentRealtimeIdentity: () => currentRealtimeRuntimeRequest,
    setRealtimeError,
    setRealtimeStatus,
    handleAsrPartial,
    handleLatency,
    resetRealtimeRecording,
  }
}
