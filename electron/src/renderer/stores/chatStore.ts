import { ElMessage } from 'element-plus'
import { defineStore } from 'pinia'
import { onScopeDispose, reactive, ref, watch } from 'vue'
import { petControl } from '@/utils/petControl'
import { chatClient } from '@/api/client'
import { CONTROL_ORIGIN, requestJson } from '@/api/clients/http-client'
import { t } from '@/i18n'
import type { ActionEnvelope, ActionEnvelopeWithTrace } from '../../shared/agent'
import type {
  ChatMessage,
  ChatOptions,
  ChatPromptProfile,
  PetControlContextPayload,
} from '../../shared/types'
import { SocketEvents } from '../net/socketClient'
import { useWorkspaceStore } from './workspaceStore'
import { DEFAULT_CHAT_OPTIONS, loadChatOptions, normalizeChatOptions, normalizePromptProfile, persistChatOptions } from './chatOptions'
import { createChatPlayback, createTtsStopEvent } from './chatStorePlayback'
import { createChatRealtime } from './chatStoreRealtime'
import { createChatSessionRuntime, withWorkspaceQuery } from './chatStoreSession'
import { createChatStream } from './chatStoreStream'
import { createChatToolProjection } from './chatStoreToolProjection'
import type { ChatHistoryRecord } from './chatStoreProjection'

export interface ChatStoreState {
  messages: ChatMessage[]
  contextStartIndex: number
  adviceFeed: ChatAdviceItem[]
  isGenerating: boolean
  isSpeaking: boolean
  isTTSPlaying: boolean
  ttsPlaybackText: string
  ttsPlaybackSegmentId: number | null
  ttsPlaybackPositionMs: number
  ttsPlaybackDurationMs: number | null
  currentSessionId: string
  currentWorkspaceId: string
  currentText: string
  asrPartialText: string
  isRecording: boolean
  realtimeStatus: 'idle' | 'connecting' | 'ready' | 'recording' | 'responding' | 'interrupting' | 'error' | 'closed'
  lastError: string | null
  lastAgentEnvelope: ActionEnvelope | null
  agentEnvelopeTimeline: ActionEnvelopeWithTrace[]
  voiceLatency: {
    asr: VoiceLatencySnapshot | null
    generation: VoiceLatencySnapshot | null
  }
}

export interface VoiceLatencySnapshot {
  kind: string
  stages: Record<string, number>
  totalMs: number
  updatedAt: string
}

export interface ChatAdviceItem {
  id: string
  content: string
  createdAt: string
  source: string
}

export interface ChatSessionRuntime {
  sessionId: string
  workspaceId: string
  requestId: string | null
  currentText: string
  isGenerating: boolean
  unread: boolean
  conversationId: string
  operationId: string | null
  turnId: string | null
  runId: string | null
  stepIndex: number | null
}

const createAdviceId = () => `advice_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

export const useChatStore = defineStore('chat', () => {
  const workspaceStore = useWorkspaceStore()
  const state = reactive<ChatStoreState>({
    messages: [],
    contextStartIndex: 0,
    adviceFeed: [],
    isGenerating: false,
    isSpeaking: false,
    isTTSPlaying: false,
    ttsPlaybackText: '',
    ttsPlaybackSegmentId: null,
    ttsPlaybackPositionMs: 0,
    ttsPlaybackDurationMs: null,
    currentSessionId: 'default',
    currentWorkspaceId: 'default',
    currentText: '',
    asrPartialText: '',
    isRecording: false,
    realtimeStatus: 'idle',
    lastError: null,
    lastAgentEnvelope: null,
    agentEnvelopeTimeline: [],
    voiceLatency: {
      asr: null,
      generation: null,
    },
  })
  const petControlContext = ref<PetControlContextPayload | null>(null)
  const companionPersonaPrompt = ref<string | null>(null)
  const promptProfile = ref<ChatPromptProfile | null>(null)
  const chatOptions = reactive<ChatOptions>(loadChatOptions())
  const sessionRuntime = reactive<Record<string, ChatSessionRuntime>>({})
  watch(chatOptions, () => persistChatOptions(chatOptions), { deep: true })

  const isPetLinkEnabled = () => chatOptions.pet_link_enabled !== false
  const isTtsEnabled = () => chatOptions.tts_enabled !== false
  const getPetControlContext = () => isPetLinkEnabled() ? petControlContext.value : null
  const requestChatOptions = (override?: Partial<ChatOptions>): ChatOptions => {
    const workspaceModel = workspaceStore.activeWorkspace.default_model?.trim()
    return normalizeChatOptions({
      ...chatOptions,
      ...(workspaceModel && !chatOptions.model ? { model: workspaceModel } : {}),
      ...(override || {}),
      prompt_profile: promptProfile.value || undefined,
      prompt_mode: promptProfile.value?.mode || override?.prompt_mode || chatOptions.prompt_mode,
    })
  }

  const activeContextMessages = () => state.messages.slice(Math.max(0, Math.min(state.contextStartIndex, state.messages.length)))

  const session = createChatSessionRuntime(state, sessionRuntime, (previousRequest) => {
    if (previousRequest) playback.rememberBlockedTtsGeneration(previousRequest.generationId)
    playback.blockActivePlayback()
    playback.stopTtsPlaybackState()
    playback.clearSentenceEmotionCues()
    realtime.resetRealtimeRecording()
    window.dispatchEvent(new CustomEvent('pet:realtime-interrupt', { detail: { source: 'manual' } }))
    window.dispatchEvent(createTtsStopEvent({ interrupted: true }))
  })
  const toolProjection = createChatToolProjection(state, session)
  const realtime = createChatRealtime(state, session, isPetLinkEnabled)
  const playback = createChatPlayback(state, session, { isPetLinkEnabled, isTtsEnabled })
  const stream = createChatStream(state, sessionRuntime, session, playback, toolProjection, {
    requestChatOptions,
    getPetControlContext,
    isPetLinkEnabled,
    activeContextMessages,
  })

  let initialized = false
  const initChatStore = () => {
    if (initialized) return
    initialized = true
    const socketClient = chatClient.getSocketClient()

    window.addEventListener('companion:job', toolProjection.handleCompanionJob)
    onScopeDispose(() => window.removeEventListener('companion:job', toolProjection.handleCompanionJob))

    socketClient.on(SocketEvents.ASR_SPEECH_START, stream.handleAsrSpeechStart)
    socketClient.on(SocketEvents.ASR_PARTIAL, realtime.handleAsrPartial)

    socketClient.on(SocketEvents.CONNECT, () => {
      state.lastError = null
    })

    socketClient.on(SocketEvents.LATENCY, realtime.handleLatency)
    socketClient.on(SocketEvents.INTERRUPT_ACK, (data: unknown) => stream.handleInterruptAck(socketClient, data))
    socketClient.on(SocketEvents.DISCONNECT, stream.handleDisconnect)
    socketClient.on(SocketEvents.ASR_FINAL, stream.handleAsrFinal)
    socketClient.on(SocketEvents.LLM_DELTA, stream.handleLlmDelta)
    socketClient.on(SocketEvents.LLM_FINAL, stream.handleLlmFinal)
    socketClient.on(SocketEvents.AGENT_RESULT, toolProjection.handleAgentResult)
    socketClient.on(SocketEvents.PET_CONTROL, playback.handlePetControl)
    socketClient.on(SocketEvents.TTS_CHUNK, (data: unknown) => {
      playback.handleTtsAudio(data, false, stream.hasPendingInterruptForSession)
    })
    socketClient.on(SocketEvents.TTS_DONE, (data: unknown) => {
      playback.handleTtsAudio(data, true, stream.hasPendingInterruptForSession)
    })
    socketClient.on(SocketEvents.ERROR, stream.handleError)

    if (typeof window !== 'undefined') {
      window.addEventListener('pet:audio-started', playback.handleAudioStarted)
      window.addEventListener('pet:audio-progress', playback.handleAudioProgress)
      window.addEventListener('pet:audio-ended', playback.handleAudioEnded)
      window.addEventListener('pet:tts-stop', playback.stopTtsPlaybackState)
    }
  }

  onScopeDispose(() => {
    stream.clearPendingInterrupts()
    if (typeof window === 'undefined') return
    window.removeEventListener('pet:audio-started', playback.handleAudioStarted)
    window.removeEventListener('pet:audio-progress', playback.handleAudioProgress)
    window.removeEventListener('pet:audio-ended', playback.handleAudioEnded)
    window.removeEventListener('pet:tts-stop', playback.stopTtsPlaybackState)
  })

  const setChatOptions = (patch: Partial<ChatOptions>) => {
    const nextOptions = normalizeChatOptions({ ...chatOptions, ...patch })
    const switches = [
      ['mcp_enabled', 'MCP'],
      ['web_search_enabled', 'Web search'],
      ['tts_enabled', 'Speech output'],
      ['pet_link_enabled', 'Pet link'],
    ] as const
    for (const [key, label] of switches) {
      if (chatOptions[key] !== nextOptions[key]) {
        console.info(`[Activity] ${label} ${nextOptions[key] ? 'enabled' : 'disabled'}`)
      }
    }
    Object.assign(chatOptions, nextOptions)
    persistChatOptions(chatOptions)
  }

  const setTtsEnabled = (enabled: boolean) => {
    setChatOptions({ tts_enabled: enabled })
    if (!enabled) {
      playback.stopTtsPlaybackState()
      playback.clearSentenceEmotionCues()
      void petControl.stopLipSync().catch((error) => {
        console.debug('[ChatStore] failed to stop pet lip sync:', error)
      })
      window.dispatchEvent(createTtsStopEvent({ petLipSyncHandled: true }))
    }
  }

  const setContextStartIndex = (index: number) => {
    const nextIndex = Math.max(0, Math.min(Math.round(index), state.messages.length))
    state.contextStartIndex = nextIndex
    state.currentText = ''
    state.asrPartialText = ''
    state.lastError = null
    state.lastAgentEnvelope = null
    state.agentEnvelopeTimeline = []
    toolProjection.clearPendingTraces()
    stream.clearPendingUserMessage()
  }

  const setPetControlContext = (context: PetControlContextPayload) => {
    petControlContext.value = context
  }

  const setCompanionPersonaPrompt = (prompt: string | null) => {
    companionPersonaPrompt.value = prompt?.trim() || null
  }

  const setPromptProfile = (profile: ChatPromptProfile | null) => {
    promptProfile.value = profile ? normalizePromptProfile(profile) ?? null : null
  }

  const appendLocalAdvice = (text: string, source = 'behavior'): ChatAdviceItem | null => {
    const content = text.trim()
    if (!content) return null
    const item = {
      id: createAdviceId(),
      content,
      createdAt: new Date().toISOString(),
      source,
    }
    state.adviceFeed.unshift({
      ...item,
    })
    state.adviceFeed = state.adviceFeed.slice(0, 20)
    return item
  }

  const appendAdviceMessage = (text: string) => {
    const content = text.trim()
    if (!content) return
    state.messages.push({ role: 'assistant', content: t('chatStore.advicePrefix', { content }), timestamp: new Date().toISOString() })
  }

  const dismissAdvice = (adviceId: string) => {
    state.adviceFeed = state.adviceFeed.filter((advice) => advice.id !== adviceId)
  }

  const promoteAdviceToMessage = (adviceId: string) => {
    const item = state.adviceFeed.find((advice) => advice.id === adviceId)
    if (!item) return false
    appendAdviceMessage(item.content)
    dismissAdvice(adviceId)
    return true
  }

  const clearAdviceFeed = () => {
    state.adviceFeed = []
  }

  const notifications = ref<Array<{ id: string; text: string; time: string }>>([])

  const addNotification = (text: string) => {
    notifications.value.unshift({ id: Date.now().toString(), text, time: new Date().toLocaleTimeString() })
    notifications.value = notifications.value.slice(0, 20)
  }

  const getAgentEnvelopeTrace = () => state.agentEnvelopeTimeline

  const removeLocalMessageAt = (index: number) => {
    if (index >= 0 && index < state.messages.length) {
      state.messages.splice(index, 1)
      if (index < state.contextStartIndex) {
        state.contextStartIndex = Math.max(0, state.contextStartIndex - 1)
      } else if (state.contextStartIndex > state.messages.length) {
        state.contextStartIndex = state.messages.length
      }
    }
  }

  const deleteMessage = async (index: number, workspaceId?: string) => {
    const messages = state.messages
    const message = messages[index]
    if (!message) return false
    if (message.id !== undefined && message.id !== null && String(message.id).trim()) {
      await requestJson<{ status: string }>(withWorkspaceQuery(`${CONTROL_ORIGIN}/api/messages/${encodeURIComponent(String(message.id))}`, workspaceId), { method: 'DELETE' })
    }
    if (state.messages === messages) {
      const currentIndex = messages.indexOf(message)
      if (currentIndex >= 0) removeLocalMessageAt(currentIndex)
    }
    return true
  }

  const updateMessage = async (index: number, content: string, workspaceId?: string) => {
    const message = state.messages[index]
    const trimmed = content.trim()
    if (!message || !trimmed) return false
    if (message.id !== undefined && message.id !== null && String(message.id).trim()) {
      const payload = await requestJson<{ status: string; message?: ChatHistoryRecord }>(withWorkspaceQuery(`${CONTROL_ORIGIN}/api/messages/${encodeURIComponent(String(message.id))}`, workspaceId), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: trimmed }),
      })
      if (payload.message?.timestamp) {
        message.timestamp = payload.message.timestamp
      }
    }
    message.content = trimmed
    return true
  }

  const trimMessagesAfter = async (index: number, workspaceId?: string) => {
    const messages = state.messages
    const message = messages[index]
    if (!message) return 0
    const trailingMessages = state.messages.slice(index + 1)
    const persistedRemoved = trailingMessages.filter((item) => item.id !== undefined && item.id !== null).length
    const hasPersistedBoundary = message.id !== undefined && message.id !== null && String(message.id).trim()
    if (hasPersistedBoundary) {
      await requestJson<{ status: string; deleted_count: number }>(withWorkspaceQuery(`${CONTROL_ORIGIN}/api/messages/${encodeURIComponent(String(message.id))}/after`, workspaceId), { method: 'DELETE' })
    }
    if (state.messages !== messages) return persistedRemoved
    const currentIndex = messages.indexOf(message)
    if (currentIndex < 0) return persistedRemoved
    state.messages.splice(currentIndex + 1)
    if (state.contextStartIndex > state.messages.length) {
      state.contextStartIndex = state.messages.length
    }
    return persistedRemoved
  }

  const regenerateFromMessage = async (index: number, workspaceId?: string) => {
    const messages = state.messages
    const message = messages[index]
    if (!message || message.role !== 'user') return 0
    const persistedRemoved = await trimMessagesAfter(index, workspaceId)
    if (state.messages === messages && messages.includes(message)) {
      stream.sendChat(message.content, { appendUser: false })
    }
    return persistedRemoved
  }

  const clearConversationMessages = async (workspaceId?: string) => {
    const messages = state.messages
    if (!state.currentSessionId) {
      session.clearLocalMessages()
      return false
    }
    if (!state.messages.some((message) => message.id !== undefined && message.id !== null)) {
      session.clearLocalMessages()
      return false
    }
    await requestJson<{ status: string }>(withWorkspaceQuery(`${CONTROL_ORIGIN}/api/sessions/${encodeURIComponent(state.currentSessionId)}/messages`, workspaceId), { method: 'DELETE' })
    if (state.messages === messages) session.clearLocalMessages()
    return true
  }

  const copyMessage = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content)
      ElMessage.success(t('chatStore.copied'))
    } catch {
      ElMessage.warning(t('chatStore.copyFailed'))
    }
  }

  const transcriptText = () => state.messages
    .map((message) => t('chatStore.transcriptLine', {
      role: message.role === 'user'
        ? t('chatStore.transcriptUser')
        : message.role === 'assistant'
          ? t('chatStore.transcriptAssistant')
          : t('chatStore.transcriptSystem'),
      content: message.content,
    }))
    .join('\n\n')

  const copyTranscript = async () => {
    const text = transcriptText()
    if (!text) {
      ElMessage.info(t('chatStore.noTranscript'))
      return
    }
    await copyMessage(text)
  }

  const copyLastAssistantMessage = async () => {
    const lastAssistant = [...state.messages].reverse().find((message) => message.role === 'assistant')
    if (!lastAssistant) {
      ElMessage.info(t('chatStore.noAssistantReply'))
      return
    }
    await copyMessage(lastAssistant.content)
  }

  const clearContext = () => {
    const timestamp = new Date().toISOString()
    state.messages.push({
      role: 'system',
      content: t('chatStore.contextCleared'),
      timestamp,
    })
    state.contextStartIndex = state.messages.length
    state.currentText = ''
    state.asrPartialText = ''
    state.lastError = null
    state.lastAgentEnvelope = null
    state.agentEnvelopeTimeline = []
    stream.clearPendingUserMessage()
  }

  const translateText = async (text: string, targetLanguage?: string) => {
    const trimmed = text.trim()
    if (!trimmed) return ''
    const payload = await requestJson<{ translated_text: string }>(`${CONTROL_ORIGIN}/api/chat/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: trimmed,
        target_language: targetLanguage || chatOptions.translation_target || DEFAULT_CHAT_OPTIONS.translation_target,
        chat_options: requestChatOptions(),
      }),
    })
    return payload.translated_text || ''
  }

  return {
    state,
    chatOptions,
    sessionRuntime,
    runningSessionIds: session.runningSessionIds,
    unreadSessionIds: session.unreadSessionIds,
    isSessionGenerating: session.isSessionGenerating,
    markSessionRead: session.markSessionRead,
    initChatStore,
    sendChat: stream.sendChat,
    applyRealtimeInputPartial: realtime.applyRealtimeInputPartial,
    applyRealtimeAssistantDelta: realtime.applyRealtimeAssistantDelta,
    setRealtimeRecording: realtime.setRealtimeRecording,
    setRealtimePlayback: realtime.setRealtimePlayback,
    completeRealtimeTurn: realtime.completeRealtimeTurn,
    getCurrentRealtimeIdentity: realtime.getCurrentRealtimeIdentity,
    setRealtimeError: realtime.setRealtimeError,
    setRealtimeStatus: realtime.setRealtimeStatus,
    setChatOptions,
    setTtsEnabled,
    activeContextMessages,
    setContextStartIndex,
    interrupt: stream.interrupt,
    setPetControlContext,
    getPetControlContext,
    setCompanionPersonaPrompt,
    setPromptProfile,
    setWorkspaceContext: session.setWorkspaceContext,
    loadHistory: session.loadHistory,
    appendLocalAdvice,
    appendAdviceMessage,
    promoteAdviceToMessage,
    dismissAdvice,
    clearAdviceFeed,
    getAgentEnvelopeTrace,
    deleteMessage,
    updateMessage,
    trimMessagesAfter,
    regenerateFromMessage,
    clearConversationMessages,
    copyMessage,
    transcriptText,
    copyTranscript,
    copyLastAssistantMessage,
    clearLocalMessages: session.clearLocalMessages,
    clearContext,
    translateText,
    notifications,
    addNotification,
  }
})
