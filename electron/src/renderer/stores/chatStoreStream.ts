import { ElMessage } from 'element-plus'
import { chatClient } from '@/api/client'
import { t } from '@/i18n'
import { petControl } from '@/utils/petControl'
import { describeFailure } from '@/shared/errors/describe-error'
import { getCompanionInterruptionEpoch, publishCompanionInterrupt, publishCompanionRuntimeEvent } from '@/app/runtime/companionRuntime'
import type { GenerationEnvelope } from '../../shared/agent'
import type { ChatMessage, ChatOptions, PetControlContextPayload } from '../../shared/types'
import { isRecord, readGenerationEnvelope, readMessageId, readString } from './chatStoreEventPayload'
import { createGenerationId, createOperationId, createRequestId, createTurnId, type createChatSessionRuntime, type RuntimeRequest } from './chatStoreSession'
import { createTtsStopEvent, type createChatPlayback } from './chatStorePlayback'
import type { createChatToolProjection } from './chatStoreToolProjection'
import type { ChatSessionRuntime, ChatStoreState } from './chatStore'

type SendChatOptions = {
  appendUser?: boolean
  onFailure?: () => void
  chatOptions?: Partial<ChatOptions>
  envelope?: GenerationEnvelope
}

export const createChatStream = (
  state: ChatStoreState,
  sessionRuntime: Record<string, ChatSessionRuntime>,
  session: ReturnType<typeof createChatSessionRuntime>,
  playback: ReturnType<typeof createChatPlayback>,
  { takeMessageTraces }: ReturnType<typeof createChatToolProjection>,
  {
    requestChatOptions,
    getPetControlContext,
    isPetLinkEnabled,
    activeContextMessages,
  }: {
    requestChatOptions: (override?: Partial<ChatOptions>) => ChatOptions
    getPetControlContext: () => PetControlContextPayload | null
    isPetLinkEnabled: () => boolean
    activeContextMessages: () => ChatMessage[]
  },
) => {
  const { ensureSessionRuntime, resolveEventRuntime, eventMatchesRuntime, requestForRuntime, completeRuntimeRequest } = session
  const { rememberBlockedTtsGeneration, stopTtsPlaybackState, clearSentenceEmotionCues } = playback
  const pendingUserMessages = new Map<string, { content: string; message: ChatMessage; onFailure?: () => void }>()
  const failedUserMessages = new WeakSet<ChatMessage>()
  const pendingInterrupts = new Map<string, { startedAt: number; sessionId: string; timeoutId: number }>()

  const hasPendingInterruptForSession = (sessionId: string) =>
    [...pendingInterrupts.values()].some((pending) => pending.sessionId === sessionId)

  const restorePendingDraft = (sessionId: string) => {
    const pending = pendingUserMessages.get(sessionId)
    pendingUserMessages.delete(sessionId)
    if (pending) failedUserMessages.add(pending.message)
    pending?.onFailure?.()
  }

  const clearPendingUserMessage = (sessionId = state.currentSessionId) => {
    pendingUserMessages.delete(sessionId)
  }

  const clearPendingInterrupts = () => {
    for (const pending of pendingInterrupts.values()) window.clearTimeout(pending.timeoutId)
    pendingInterrupts.clear()
  }

  const sendChat = (text: string, options: SendChatOptions = {}) => {
    const trimmed = text.trim()
    if (!trimmed) return false

    const socketClient = chatClient.getSocketClient()
    if (!socketClient.isConnected()) {
      const message = t('chatStore.channelNotConnected')
      state.lastError = message
      ElMessage.warning(message)
      return false
    }

    // A new text turn supersedes any in-flight generation and queued speech.
    // Without this, AudioPlayer can continue speaking the previous answer
    // while the new answer is already rendered in the chat panel.
    const activeRuntime = sessionRuntime[state.currentSessionId]
    if (activeRuntime?.isGenerating || state.isTTSPlaying || state.isSpeaking) {
      interrupt('manual')
    }

    const shouldAppendUser = options.appendUser !== false
    const sessionId = state.currentSessionId
    const workspaceId = state.currentWorkspaceId
    let pendingUserIndex: number | null = null
    const lastMessage = state.messages.at(-1)
    if (shouldAppendUser && lastMessage?.content === trimmed && failedUserMessages.has(lastMessage)) {
      pendingUserIndex = state.messages.length - 1
      failedUserMessages.delete(lastMessage)
    } else if (shouldAppendUser) {
      pendingUserIndex = state.messages.push({ role: 'user', content: trimmed, timestamp: new Date().toISOString() }) - 1
    } else {
      const lastIndex = state.messages.length - 1
      const lastMessage = state.messages[lastIndex]
      if (lastMessage?.role === 'user' && lastMessage.id === undefined && lastMessage.content === trimmed) {
        pendingUserIndex = lastIndex
      }
    }
    if (pendingUserIndex !== null) {
      pendingUserMessages.set(sessionId, {
        content: trimmed,
        message: state.messages[pendingUserIndex],
        onFailure: options.onFailure,
      })
    }

    const requestId = options.envelope?.requestId || createRequestId()
    const requestOptions = requestChatOptions(options.chatOptions)
    const runtimeRequest: RuntimeRequest = {
      requestId,
      generationId: options.envelope?.generationId || createGenerationId(),
      turnId: options.envelope?.turnId || createTurnId(),
      interruptionEpoch: options.envelope?.interruptionEpoch ?? getCompanionInterruptionEpoch(),
      sessionId,
      workspaceId,
      ttsEnabled: requestOptions.tts_enabled !== false,
      lastLlmSequence: -1,
      llmFinalReceived: false,
      conversationId: options.envelope?.conversationId || sessionId,
      operationId: options.envelope?.operationId || createOperationId(),
      runId: null,
      stepIndex: options.envelope?.stepIndex ?? 0,
    }
    const runtime = ensureSessionRuntime(sessionId, workspaceId)
    session.startRuntimeRequest(runtime, runtimeRequest)
    runtime.currentText = ''
    runtime.isGenerating = true
    runtime.unread = false
    state.currentText = ''
    state.isGenerating = true
    state.lastError = null
    clearSentenceEmotionCues()
    if (isPetLinkEnabled()) {
      void publishCompanionRuntimeEvent({
        source: 'chat',
        activity: 'thinking',
        requestId,
        interruptionEpoch: runtimeRequest.interruptionEpoch,
      })
    }

    const contextMessages = activeContextMessages()
    const petContext = getPetControlContext() || undefined
    const dispatchAgentChat = () => {
      const pendingRuntime = sessionRuntime[sessionId]
      if (pendingRuntime?.requestId !== requestId || !pendingRuntime.isGenerating) return
      const result = socketClient.sendAgentChat(
        contextMessages,
        sessionId,
        petContext,
        requestId,
        workspaceId,
        requestOptions,
        runtimeRequest.interruptionEpoch,
        runtimeRequest.generationId,
        runtimeRequest.turnId,
        {
          conversationId: runtimeRequest.conversationId,
          operationId: runtimeRequest.operationId,
          stepIndex: runtimeRequest.stepIndex,
          runId: runtimeRequest.runId || undefined,
        },
      )
      if (result.status !== 'accepted') {
        pendingRuntime.isGenerating = false
        pendingRuntime.currentText = ''
        completeRuntimeRequest(pendingRuntime, requestId)
        const pending = pendingUserMessages.get(sessionId)
        if (pending) failedUserMessages.add(pending.message)
        clearPendingUserMessage(sessionId)
        state.isGenerating = false
        state.currentText = ''
        state.lastError = t('chatStore.channelNotConnected')
        return false
      }
      return true
    }
    return dispatchAgentChat() === true
  }

  const interrupt = (source: 'manual' | 'voice' = 'manual') => {
    void publishCompanionInterrupt('chat')
    window.dispatchEvent(new CustomEvent('pet:realtime-interrupt', { detail: { source } }))
    const socketClient = chatClient.getSocketClient()
    if (socketClient.isConnected()) {
      const requestId = sessionRuntime[state.currentSessionId]?.requestId || `interrupt_${createRequestId()}`
      const sessionId = state.currentSessionId
      const timeoutId = window.setTimeout(() => pendingInterrupts.delete(requestId), 2000)
      pendingInterrupts.set(requestId, {
        startedAt: performance.now(),
        sessionId,
        timeoutId,
      })
      const result = socketClient.sendInterrupt(state.currentSessionId, requestId, source)
      if (result.status !== 'accepted') {
        window.clearTimeout(timeoutId)
        pendingInterrupts.delete(requestId)
        ElMessage.info(t('chatStore.interruptLocalOnly'))
      }
    } else {
      ElMessage.info(t('chatStore.interruptLocalOnly'))
    }

    state.isGenerating = false
    state.currentText = ''
    const runtime = ensureSessionRuntime(state.currentSessionId, state.currentWorkspaceId)
    runtime.isGenerating = false
    runtime.currentText = ''
    const request = requestForRuntime(runtime)
    if (request) rememberBlockedTtsGeneration(request.generationId)
    session.cancelRuntimeRequest(runtime)
    clearPendingUserMessage(runtime.sessionId)
    stopTtsPlaybackState()
    clearSentenceEmotionCues()
    void petControl.stopLipSync({ interrupted: true }).catch((error) => {
      console.debug('[ChatStore] failed to stop pet lip sync:', error)
    })
    window.dispatchEvent(createTtsStopEvent({ interrupted: true, petLipSyncHandled: true }))
  }

  const handleAsrSpeechStart = () => {
    if (!state.isGenerating && !state.isTTSPlaying && !state.isSpeaking) return
    interrupt('voice')
  }

  const handleAsrFinal = (data: unknown) => {
    if (readString(data, 'session_id') !== state.currentSessionId) return
    const text = readString(data, 'text').trim()
    const envelope = readGenerationEnvelope(data)
    state.asrPartialText = ''
    if (!text || !envelope) return
    if (
      (state.isGenerating || state.isTTSPlaying || state.isSpeaking) &&
      !hasPendingInterruptForSession(state.currentSessionId)
    ) {
      interrupt('voice')
    }
    state.messages.push({ role: 'user', content: text, timestamp: new Date().toISOString() })
    sendChat(text, { appendUser: false, envelope })
  }

  const handleInterruptAck = (socketClient: ReturnType<typeof chatClient.getSocketClient>, data: unknown) => {
    const requestId = readString(data, 'request_id')
    const pending = pendingInterrupts.get(requestId)
    if (pending === undefined || readString(data, 'session_id') !== pending.sessionId) return
    window.clearTimeout(pending.timeoutId)
    pendingInterrupts.delete(requestId)
    const generationId = readString(data, 'generation_id')
    rememberBlockedTtsGeneration(generationId)
    socketClient.sendClientTiming('interrupt_ack', {
      sessionId: readString(data, 'session_id') || state.currentSessionId,
      generationId: generationId || undefined,
      elapsedMs: Math.max(0, performance.now() - pending.startedAt),
    })
  }

  const handleDisconnect = () => {
    clearPendingInterrupts()
    playback.clearBlockedGenerations()
    session.resetDisconnectedRequests()
    state.isGenerating = false
    state.currentText = ''
    for (const sessionId of [...pendingUserMessages.keys()]) restorePendingDraft(sessionId)
    stopTtsPlaybackState()
    clearSentenceEmotionCues()
    window.dispatchEvent(createTtsStopEvent({ interrupted: true }))
    state.lastError = t('chatStore.channelDisconnected')
  }

  const handleLlmDelta = (data: unknown) => {
    const token = readString(data, 'token')
    if (!token) return
    const runtime = resolveEventRuntime(data)
    if (!runtime || !eventMatchesRuntime(data, runtime, { checkSequence: true })) return
    if (requestForRuntime(runtime)?.llmFinalReceived) return
    runtime.currentText += token
    runtime.isGenerating = true
    if (runtime.sessionId === state.currentSessionId) {
      state.currentText = runtime.currentText
      state.isGenerating = true
      state.lastError = null
    }
  }

  const handleLlmFinal = (data: unknown) => {
    const runtime = resolveEventRuntime(data)
    if (!runtime || !eventMatchesRuntime(data, runtime, { checkSequence: true })) return
    const runtimeRequest = requestForRuntime(runtime)
    if (runtimeRequest?.llmFinalReceived) return
    if (runtimeRequest) runtimeRequest.llmFinalReceived = true
    const text = readString(data, 'text')
    const userMessageId = readMessageId(data, 'user_message_id')
    const assistantMessageId = readMessageId(data, 'assistant_message_id')
    const pending = pendingUserMessages.get(runtime.sessionId)
    const isActiveSession = runtime.sessionId === state.currentSessionId
    if (userMessageId !== undefined && pending && isActiveSession) {
      const message = pending.message
      if (
        message?.role === 'user' &&
        message.id === undefined &&
        message.content === pending.content
      ) {
        message.id = userMessageId
      }
    }
    pendingUserMessages.delete(runtime.sessionId)
    const assistantTimestamp = readString(data, 'assistant_timestamp') || readString(data, 'timestamp') || new Date().toISOString()
    const responseRequestId = readString(data, 'request_id') || runtime.requestId || ''
    const traces = responseRequestId ? takeMessageTraces(responseRequestId) : undefined
    const messageMetadata = traces
      ? { request_id: responseRequestId, ...traces }
      : responseRequestId ? { request_id: responseRequestId } : {}
    const assistantAlreadyVisible = assistantMessageId !== undefined && state.messages.some((message) => message.id === assistantMessageId)
    if (isActiveSession && text && !assistantAlreadyVisible) {
      state.messages.push({ id: assistantMessageId, role: 'assistant', content: text, timestamp: assistantTimestamp, ...messageMetadata })
    } else if (isActiveSession && runtime.currentText && !assistantAlreadyVisible) {
      state.messages.push({ id: assistantMessageId, role: 'assistant', content: runtime.currentText, timestamp: assistantTimestamp, ...messageMetadata })
    }
    runtime.currentText = ''
    runtime.isGenerating = false
    runtime.unread = !isActiveSession
    const ttsExpected = isRecord(data) && data.tts_expected === false
      ? false
      : runtimeRequest?.ttsEnabled
    if (!ttsExpected) completeRuntimeRequest(runtime, responseRequestId || runtime.requestId)
    if (isActiveSession) {
      state.currentText = ''
      state.isGenerating = false
      state.lastError = null
    }
    if (isActiveSession && isPetLinkEnabled()) {
      void publishCompanionRuntimeEvent({
        source: 'chat',
        activity: 'idle',
        durationMs: 800,
        requestId: responseRequestId || runtimeRequest?.requestId,
        interruptionEpoch: runtimeRequest?.interruptionEpoch,
      })
    }
  }

  const handleError = (data: unknown) => {
    const message = readString(data, 'message') || readString(data, 'error') || t('chatStore.serviceErrorFallback')
    const code = readString(data, 'code')
    if (code.startsWith('ASR_')) {
      if (readString(data, 'session_id') !== state.currentSessionId) return
      state.asrPartialText = ''
      state.lastError = message
      return
    }
    const runtime = resolveEventRuntime(data)
    const isActiveSession = !runtime || runtime.sessionId === state.currentSessionId
    const ownedRuntimeError = code.startsWith('LLM') || code.startsWith('GEN') || code.startsWith('AGENT') || code.startsWith('TTS') || code === 'chat_error'
    if (ownedRuntimeError && (!runtime || !eventMatchesRuntime(data, runtime))) return
    // Explain the failure the same way the REST panels do; a bare code or raw
    // upstream text is not something a user can act on.
    const explained = describeFailure(data, message)
    if (isActiveSession) state.lastError = explained
    if (code.startsWith('LLM') || code.startsWith('GEN') || code.startsWith('AGENT') || code === 'chat_error') {
      if (runtime) {
        runtime.isGenerating = false
        runtime.currentText = ''
        completeRuntimeRequest(runtime)
        restorePendingDraft(runtime.sessionId)
      }
      if (isActiveSession) {
        state.isGenerating = false
        state.currentText = ''
      }
    }
    if (code.startsWith('TTS')) {
      if (isActiveSession) {
        stopTtsPlaybackState()
        window.dispatchEvent(createTtsStopEvent())
      }
      if (runtime) completeRuntimeRequest(runtime)
    }
    if (isActiveSession) ElMessage.error(explained)
  }

  return {
    sendChat,
    interrupt,
    hasPendingInterruptForSession,
    clearPendingInterrupts,
    clearPendingUserMessage,
    handleAsrSpeechStart,
    handleAsrFinal,
    handleInterruptAck,
    handleDisconnect,
    handleLlmDelta,
    handleLlmFinal,
    handleError,
  }
}
