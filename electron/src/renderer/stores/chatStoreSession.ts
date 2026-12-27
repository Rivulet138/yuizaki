import { computed } from 'vue'
import { CONTROL_ORIGIN, requestJson } from '@/api/clients/http-client'
import { readGenerationEnvelope, readNumber, readString } from './chatStoreEventPayload'
import { projectHistoryMessages, type ChatHistoryRecord } from './chatStoreProjection'
import type { ChatSessionRuntime, ChatStoreState } from './chatStore'

export type RuntimeRequest = {
  requestId: string
  generationId: string
  turnId: string
  interruptionEpoch: number
  sessionId: string
  workspaceId: string
  ttsEnabled: boolean
  lastLlmSequence: number
  llmFinalReceived: boolean
  conversationId: string
  operationId: string
  runId: string | null
  stepIndex: number
}

export const withWorkspaceQuery = (url: string, workspaceId?: string | null) => {
  const cleanWorkspaceId = workspaceId?.trim()
  return cleanWorkspaceId ? `${url}${url.includes('?') ? '&' : '?'}workspace_id=${encodeURIComponent(cleanWorkspaceId)}` : url
}

export const createRequestId = () => `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
export const createGenerationId = () => `gen_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
export const createTurnId = () => `turn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
export const createOperationId = () => `op_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

export const createChatSessionRuntime = (
  state: ChatStoreState,
  sessionRuntime: Record<string, ChatSessionRuntime>,
  onSessionChange: (previousRequest: RuntimeRequest | undefined) => void,
) => {
  const runtimeRequests = new Map<string, RuntimeRequest>()
  const completedRuntimeRequests = new Map<string, RuntimeRequest>()
  let currentRuntimeRequest: RuntimeRequest | null = null
  let historyLoadEpoch = 0

  const getActiveRequest = (requestId: string) => runtimeRequests.get(requestId)
  const getCompletedRequest = (requestId: string) => completedRuntimeRequests.get(requestId)
  const findRequest = (requestId: string) => getActiveRequest(requestId) ?? getCompletedRequest(requestId)
  const getCurrentRequest = () => currentRuntimeRequest

  const ensureSessionRuntime = (sessionId: string, workspaceId = state.currentWorkspaceId): ChatSessionRuntime => {
    const id = sessionId.trim() || 'default'
    const existing = sessionRuntime[id]
    if (existing) {
      if (workspaceId) existing.workspaceId = workspaceId
      return existing
    }
    const created: ChatSessionRuntime = {
      sessionId: id,
      workspaceId: workspaceId.trim() || 'default',
      requestId: null,
      currentText: '',
      isGenerating: false,
      unread: false,
      conversationId: id,
      operationId: null,
      turnId: null,
      runId: null,
      stepIndex: null,
    }
    sessionRuntime[id] = created
    return created
  }

  const resolveEventRuntime = (data: unknown): ChatSessionRuntime | null => {
    const sessionId = readString(data, 'session_id').trim()
    if (sessionId) return ensureSessionRuntime(sessionId)
    const requestId = readString(data, 'request_id').trim()
    const request = requestId
      ? findRequest(requestId)
      : undefined
    if (request) return ensureSessionRuntime(request.sessionId, request.workspaceId)
    const running = Object.values(sessionRuntime).filter((runtime) => runtime.isGenerating)
    if (running.length > 1) return null
    if (running.length === 1 && running[0].sessionId !== state.currentSessionId) return null
    return ensureSessionRuntime(state.currentSessionId, state.currentWorkspaceId)
  }

  const eventMatchesRuntime = (
    data: unknown,
    runtime: ChatSessionRuntime,
    options: { checkSequence?: boolean; allowCompleted?: boolean } = {},
  ) => {
    const envelope = readGenerationEnvelope(data)
    if (!envelope) return false
    const { requestId, generationId, turnId, interruptionEpoch } = envelope
    const activeRequest = runtime.requestId ? runtimeRequests.get(runtime.requestId) : undefined
    const request = activeRequest?.requestId === requestId
      ? activeRequest
      : options.allowCompleted
        ? completedRuntimeRequests.get(requestId)
        : undefined
    if (!request || request.sessionId !== runtime.sessionId) return false
    if (generationId !== request.generationId || turnId !== request.turnId) return false
    if (interruptionEpoch !== request.interruptionEpoch) return false
    if (envelope.conversationId !== undefined && envelope.conversationId !== request.conversationId) return false
    if (envelope.operationId !== undefined && envelope.operationId !== request.operationId) return false
    if (envelope.stepIndex !== undefined && envelope.stepIndex !== request.stepIndex) return false
    if (options.checkSequence) {
      const sequence = readNumber(data, 'sequence')
      if (sequence === undefined || !Number.isInteger(sequence) || sequence < 0 || sequence <= request.lastLlmSequence) return false
      request.lastLlmSequence = sequence
    }
    return true
  }

  const requestForRuntime = (runtime: ChatSessionRuntime) =>
    runtime.requestId ? runtimeRequests.get(runtime.requestId) : undefined

  const completeRuntimeRequest = (runtime: ChatSessionRuntime, requestId = runtime.requestId) => {
    if (!requestId || runtime.requestId !== requestId) return
    const request = runtimeRequests.get(requestId)
    runtimeRequests.delete(requestId)
    if (request) {
      completedRuntimeRequests.set(requestId, request)
      if (completedRuntimeRequests.size > 64) {
        const oldest = completedRuntimeRequests.keys().next().value
        if (oldest) completedRuntimeRequests.delete(oldest)
      }
    }
    runtime.requestId = null
    if (currentRuntimeRequest?.requestId === requestId) currentRuntimeRequest = null
  }

  const runningSessionIds = computed(() => Object.values(sessionRuntime)
    .filter((runtime) => runtime.isGenerating)
    .map((runtime) => runtime.sessionId))
  const unreadSessionIds = computed(() => Object.values(sessionRuntime)
    .filter((runtime) => runtime.unread)
    .map((runtime) => runtime.sessionId))
  const isSessionGenerating = (sessionId: string) => Boolean(sessionRuntime[sessionId]?.isGenerating)
  const markSessionRead = (sessionId: string) => {
    const runtime = sessionRuntime[sessionId]
    if (runtime) runtime.unread = false
  }

  const startRuntimeRequest = (runtime: ChatSessionRuntime, runtimeRequest: RuntimeRequest) => {
    const { requestId } = runtimeRequest
    if (runtime.requestId) runtimeRequests.delete(runtime.requestId)
    runtimeRequests.set(requestId, runtimeRequest)
    currentRuntimeRequest = runtimeRequest
    runtime.requestId = requestId
    runtime.conversationId = runtimeRequest.conversationId
    runtime.operationId = runtimeRequest.operationId
    runtime.turnId = runtimeRequest.turnId
    runtime.runId = runtimeRequest.runId
    runtime.stepIndex = runtimeRequest.stepIndex
  }

  const cancelRuntimeRequest = (runtime: ChatSessionRuntime) => {
    if (runtime.requestId) runtimeRequests.delete(runtime.requestId)
    runtime.requestId = null
    currentRuntimeRequest = null
  }

  const resetDisconnectedRequests = () => {
    runtimeRequests.clear()
    completedRuntimeRequests.clear()
    for (const runtime of Object.values(sessionRuntime)) {
      runtime.isGenerating = false
      runtime.currentText = ''
      runtime.requestId = null
    }
  }

  const setWorkspaceContext = (workspaceId: string, sessionId: string) => {
    historyLoadEpoch += 1
    if (state.currentSessionId !== sessionId || state.currentWorkspaceId !== workspaceId) {
      const previous = sessionRuntime[state.currentSessionId]
      const previousRequest = previous ? requestForRuntime(previous) : undefined
      onSessionChange(previousRequest)
      state.messages = []
      state.contextStartIndex = 0
      state.lastAgentEnvelope = null
      state.agentEnvelopeTimeline = []
    }
    state.currentWorkspaceId = workspaceId
    state.currentSessionId = sessionId
    const runtime = ensureSessionRuntime(sessionId, workspaceId)
    state.currentText = runtime.currentText
    state.isGenerating = runtime.isGenerating
    state.asrPartialText = ''
    state.lastError = null
    currentRuntimeRequest = runtime.requestId ? runtimeRequests.get(runtime.requestId) || null : null
    markSessionRead(sessionId)
  }

  const loadHistory = async (sessionId: string, workspaceId?: string) => {
    setWorkspaceContext(workspaceId || state.currentWorkspaceId, sessionId)
    const requestEpoch = ++historyLoadEpoch
    const messagesAtStart = new Set(state.messages)
    const payload = await requestJson<{ history: ChatHistoryRecord[] }>(
      withWorkspaceQuery(`${CONTROL_ORIGIN}/api/history/${encodeURIComponent(sessionId)}?limit=50`, workspaceId),
    )
    if (requestEpoch !== historyLoadEpoch || state.currentSessionId !== sessionId) return
    const localMessages = state.messages.filter((message) => message.id === undefined || !messagesAtStart.has(message))
    const historyMessages = projectHistoryMessages(payload.history)
    const persistedIds = new Set(historyMessages.flatMap((message) => message.id === undefined ? [] : [message.id]))
    state.messages = [...historyMessages, ...localMessages.filter((message) => message.id === undefined || !persistedIds.has(message.id))]
    state.contextStartIndex = 0
    const runtime = ensureSessionRuntime(sessionId, workspaceId || state.currentWorkspaceId)
    state.currentText = runtime.currentText
    state.asrPartialText = ''
    state.isGenerating = runtime.isGenerating
    state.lastError = null
    state.lastAgentEnvelope = null
    state.agentEnvelopeTimeline = []
    markSessionRead(sessionId)
  }

  const clearLocalMessages = () => {
    historyLoadEpoch += 1
    state.messages = []
    state.contextStartIndex = 0
    state.currentText = ''
    state.asrPartialText = ''
    state.lastError = null
    state.lastAgentEnvelope = null
    state.agentEnvelopeTimeline = []
  }

  return {
    ensureSessionRuntime,
    resolveEventRuntime,
    eventMatchesRuntime,
    requestForRuntime,
    completeRuntimeRequest,
    startRuntimeRequest,
    cancelRuntimeRequest,
    resetDisconnectedRequests,
    getActiveRequest,
    getCompletedRequest,
    findRequest,
    getCurrentRequest,
    runningSessionIds,
    unreadSessionIds,
    isSessionGenerating,
    markSessionRead,
    setWorkspaceContext,
    loadHistory,
    clearLocalMessages,
  }
}
