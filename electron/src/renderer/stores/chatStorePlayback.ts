import { chatClient } from '@/api/client'
import { publishCompanionRuntimeEvent } from '@/app/runtime/companionRuntime'
import { isPetLipSyncViseme, type PetSentenceEmotionCue, type PetVisemeCue } from '../../shared/pet-control'
import { normalizeSentenceEmotionCues } from '../pet-sentence-emotion-scheduler'
import { isRecord, readNumber, readString, type UnknownRecord } from './chatStoreEventPayload'
import type { ChatStoreState } from './chatStore'
import type { createChatSessionRuntime } from './chatStoreSession'

export const createTtsStopEvent = (detail?: { interrupted?: boolean; petLipSyncHandled?: boolean }) =>
  new CustomEvent('pet:tts-stop', { detail })

type PcmAudioPayload = {
  audio: Uint8Array
  audioFormat: 'pcm_s16le'
  sampleRate: number
  channels: number
  sampleWidthBytes: 2
}

const normalizeVisemeCues = (value: unknown): PetVisemeCue[] => {
  if (!Array.isArray(value)) return []
  return value
    .slice(0, 256)
    .flatMap((item): PetVisemeCue[] => {
      const viseme = readString(item, 'viseme')
      const offsetMs = readNumber(item, 'offset_ms')
      if (!isPetLipSyncViseme(viseme) || offsetMs === undefined || offsetMs < 0) return []
      const durationMs = readNumber(item, 'duration_ms')
      const weight = readNumber(item, 'weight')
      return [{
        viseme,
        offsetMs: Math.min(10 * 60 * 1_000, offsetMs),
        ...(durationMs !== undefined && durationMs > 0
          ? { durationMs: Math.min(60_000, durationMs) }
          : {}),
        ...(weight !== undefined ? { weight: Math.max(0, Math.min(1, weight)) } : {}),
      }]
    })
    .sort((left, right) => left.offsetMs - right.offsetMs)
}

const readBinaryBytes = (value: unknown): Uint8Array | null => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (isRecord(value) && value.type === 'Buffer' && Array.isArray(value.data)) {
    const bytes = value.data.filter((item): item is number => (
      typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 255
    ))
    return bytes.length === value.data.length ? Uint8Array.from(bytes) : null
  }
  return null
}

const readPcmAudio = (value: unknown): PcmAudioPayload | null => {
  if (!isRecord(value) || readString(value, 'audio_format') !== 'pcm_s16le') return null
  const audio = readBinaryBytes(value.audio)
  const sampleRate = readNumber(value, 'sample_rate')
  const channels = readNumber(value, 'channels')
  const sampleWidthBytes = readNumber(value, 'sample_width_bytes')
  if (
    !audio?.byteLength
    || !sampleRate
    || sampleRate < 8_000
    || sampleRate > 192_000
    || !channels
    || channels < 1
    || channels > 2
    || sampleWidthBytes !== 2
  ) return null
  return {
    audio,
    audioFormat: 'pcm_s16le',
    sampleRate,
    channels,
    sampleWidthBytes: 2,
  }
}

export const createChatPlayback = (
  state: ChatStoreState,
  session: ReturnType<typeof createChatSessionRuntime>,
  {
    isPetLinkEnabled,
    isTtsEnabled,
  }: {
    isPetLinkEnabled: () => boolean
    isTtsEnabled: () => boolean
  },
) => {
  const { resolveEventRuntime, eventMatchesRuntime, ensureSessionRuntime, completeRuntimeRequest } = session
  let activePlaybackGenerationId: string | null = null
  let activePlaybackUtteranceId: string | null = null
  let pendingSentenceEmotionCues: PetSentenceEmotionCue[] = []
  const blockedTtsGenerations = new Set<string>()
  const reportedPlaybackGenerations = new Set<string>()

  const rememberBlockedTtsGeneration = (generationId: string) => {
    if (!generationId) return
    blockedTtsGenerations.add(generationId)
    if (blockedTtsGenerations.size > 64) {
      const oldest = blockedTtsGenerations.values().next().value
      if (oldest) blockedTtsGenerations.delete(oldest)
    }
  }

  const stopTtsPlaybackState = () => {
    state.isSpeaking = false
    state.isTTSPlaying = false
    state.ttsPlaybackText = ''
    state.ttsPlaybackSegmentId = null
    state.ttsPlaybackPositionMs = 0
    state.ttsPlaybackDurationMs = null
    activePlaybackGenerationId = null
    activePlaybackUtteranceId = null
    if (isPetLinkEnabled()) {
      const request = session.getCurrentRequest()
      void publishCompanionRuntimeEvent({
        source: 'chat',
        activity: 'idle',
        requestId: request?.requestId,
        interruptionEpoch: request?.interruptionEpoch,
      })
    }
  }

  const handleAudioStarted = (event: Event) => {
    if (!isTtsEnabled()) {
      stopTtsPlaybackState()
      window.dispatchEvent(createTtsStopEvent())
      return
    }
    const detail = (event as CustomEvent<UnknownRecord>).detail
    const eventGenerationId = readString(detail, 'generationId')
    const eventSessionId = readString(detail, 'sessionId')
    if ((eventSessionId && eventSessionId !== state.currentSessionId) || blockedTtsGenerations.has(eventGenerationId)) return
    state.isSpeaking = true
    state.isTTSPlaying = true
    const segmentId = readNumber(detail, 'segmentId')
    const previousSegmentId = state.ttsPlaybackSegmentId
    state.ttsPlaybackSegmentId = segmentId ?? null
    const generationId = readString(detail, 'generationId')
    const utteranceId = readString(detail, 'utteranceId')
    const isNewGeneration = Boolean(generationId && generationId !== activePlaybackGenerationId)
    const isNewUtterance = isNewGeneration || (utteranceId
      ? utteranceId !== activePlaybackUtteranceId
      : segmentId !== undefined && segmentId !== previousSegmentId)

    if (isNewGeneration) {
      activePlaybackGenerationId = generationId
      state.ttsPlaybackText = ''
    }
    if (isNewUtterance) {
      activePlaybackUtteranceId = utteranceId || null
      state.ttsPlaybackPositionMs = 0
      const startedDurationMs = readNumber(detail, 'durationMs')
      state.ttsPlaybackDurationMs = startedDurationMs !== undefined && startedDurationMs > 0
        ? Math.round(startedDurationMs)
        : null
    }
    const startedText = readString(detail, 'text')
    if (startedText) state.ttsPlaybackText = startedText
    const sequence = readNumber(detail, 'sequence')
    if (generationId && (sequence === undefined || sequence === 0) && !reportedPlaybackGenerations.has(generationId)) {
      reportedPlaybackGenerations.add(generationId)
      if (reportedPlaybackGenerations.size > 64) {
        const oldest = reportedPlaybackGenerations.values().next().value
        if (oldest) reportedPlaybackGenerations.delete(oldest)
      }
      chatClient.getSocketClient().sendClientTiming('playback_start', {
        sessionId: state.currentSessionId,
        generationId,
      })
    }
  }

  const handleAudioProgress = (event: Event) => {
    const detail = (event as CustomEvent<UnknownRecord>).detail
    const segmentId = readNumber(detail, 'segmentId')
    const generationId = readString(detail, 'generationId')
    if (generationId && generationId !== activePlaybackGenerationId) return
    const utteranceId = readString(detail, 'utteranceId')
    if (utteranceId
      ? utteranceId !== activePlaybackUtteranceId
      : segmentId === undefined || state.ttsPlaybackSegmentId !== segmentId) return
    if (segmentId !== undefined) state.ttsPlaybackSegmentId = segmentId
    const positionMs = readNumber(detail, 'currentTimeMs')
    if (positionMs !== undefined) state.ttsPlaybackPositionMs = Math.max(0, Math.round(positionMs))
    const durationMs = readNumber(detail, 'durationMs')
    if (durationMs !== undefined && durationMs > 0) state.ttsPlaybackDurationMs = Math.round(durationMs)
  }

  const handleAudioEnded = (event: Event) => {
    const generationId = readString((event as CustomEvent<UnknownRecord>).detail, 'generationId')
    if (generationId && generationId !== activePlaybackGenerationId) return
    stopTtsPlaybackState()
  }

  const handlePetControl = (data: unknown) => {
    const runtime = resolveEventRuntime(data)
    if (!runtime || runtime.sessionId !== state.currentSessionId || !eventMatchesRuntime(data, runtime, { allowCompleted: true })) return
    if (!isPetLinkEnabled()) {
      pendingSentenceEmotionCues = []
      return
    }
    const payload = isRecord(data) && isRecord(data.pet_control)
      ? {
          ...data.pet_control,
          ...(isRecord(data.avatar_command) ? { avatar_command: data.avatar_command } : {}),
        }
      : isRecord(data)
        ? data
        : null
    if (!payload) return
    const runtimeRequest = runtime.requestId
      ? session.getActiveRequest(runtime.requestId)
      : session.getCompletedRequest(readString(data, 'request_id').trim())
    const controlEnvelope = {
      version: 1 as const,
      sessionId: runtime.sessionId,
      generationId: runtimeRequest?.generationId,
      turnId: runtimeRequest?.turnId,
      requestId: runtimeRequest?.requestId,
      interruptionEpoch: runtimeRequest?.interruptionEpoch,
    }
    pendingSentenceEmotionCues = normalizeSentenceEmotionCues(payload.sentence_emotions)
    const currentRequest = session.getCurrentRequest()
    void publishCompanionRuntimeEvent({
      source: 'chat',
      activity: 'executing',
      durationMs: 2200,
      requestId: currentRequest?.requestId,
      interruptionEpoch: currentRequest?.interruptionEpoch,
    })
    window.dispatchEvent(
      new CustomEvent('pet:llm-control', {
        detail: {
          ...payload,
          ...controlEnvelope,
          petLinkEnabled: isPetLinkEnabled(),
        },
      }),
    )
  }

  const handleTtsAudio = (
    data: unknown,
    finalEvent: boolean,
    hasPendingInterruptForSession: (sessionId: string) => boolean,
  ) => {
    const sessionId = readString(data, 'session_id') || state.currentSessionId
    const generationId = readString(data, 'generation_id')
    const requestIdFromEvent = readString(data, 'request_id').trim()
    const request = requestIdFromEvent ? session.getActiveRequest(requestIdFromEvent) : undefined
    const runtime = ensureSessionRuntime(sessionId, request?.workspaceId || state.currentWorkspaceId)
    if (!eventMatchesRuntime(data, runtime)) return
    const isActiveSession = sessionId === state.currentSessionId
    if (
      hasPendingInterruptForSession(sessionId) ||
      (generationId && blockedTtsGenerations.has(generationId))
    ) {
      if (finalEvent && isRecord(data) && data.complete === true) completeRuntimeRequest(runtime)
      return
    }
    const requestId = runtime.requestId
    const audioUrl = readString(data, 'audio_url')
    const pcmAudio = readPcmAudio(data)
    const streamComplete = finalEvent && (isRecord(data) ? data.complete === true : true)
    if (!audioUrl && !pcmAudio) {
      if (streamComplete) {
        pendingSentenceEmotionCues = []
        if (isActiveSession) {
          window.dispatchEvent(new CustomEvent('pet:tts-stream-complete', {
            detail: { generationId: generationId || undefined },
          }))
        }
        completeRuntimeRequest(runtime, requestId)
      }
      return
    }
    if (!isActiveSession) {
      if (finalEvent) completeRuntimeRequest(runtime, requestId)
      return
    }
    if (!isTtsEnabled()) {
      stopTtsPlaybackState()
      pendingSentenceEmotionCues = []
      window.dispatchEvent(createTtsStopEvent())
      if (finalEvent) completeRuntimeRequest(runtime, requestId)
      return
    }
    const petLinkEnabled = isPetLinkEnabled()
    // TTS events are generation-scoped. Never label a segment with the last
    // assistant reply when a provider omitted its text field; that hides
    // stale/misrouted audio instead of exposing the protocol defect.
    const segmentText = readString(data, 'text')
    const sequence = readNumber(data, 'sequence')
    const chunkIndex = readNumber(data, 'chunk_index') ?? 0
    const hasFinalField = isRecord(data) && typeof data.is_final === 'boolean'
    const isFinal = hasFinalField ? data.is_final as boolean : finalEvent
    state.isTTSPlaying = true
    state.isSpeaking = true
    if (petLinkEnabled) {
      const currentRequest = session.getCurrentRequest()
      void publishCompanionRuntimeEvent({
        source: 'chat',
        activity: 'speaking',
        requestId: currentRequest?.requestId,
        interruptionEpoch: currentRequest?.interruptionEpoch,
      })
    }
    const eventDetail: { text?: string; sentenceEmotionCues?: PetSentenceEmotionCue[]; visemeCues?: PetVisemeCue[]; petLinkEnabled?: boolean; sessionId?: string; generationId?: string; turnId?: string; requestId?: string; conversationId?: string; operationId?: string; runId?: string; stepIndex?: number; interruptionEpoch?: number; version?: 1; sequence?: number; isFinal?: boolean; durationMs?: number } = {
      sessionId,
      turnId: readString(data, 'turn_id'),
      requestId: requestIdFromEvent,
      interruptionEpoch: readNumber(data, 'interruption_epoch'),
      version: 1,
    }
    const conversationId = readString(data, 'conversation_id') || readString(data, 'conversationId')
    const operationId = readString(data, 'operation_id') || readString(data, 'operationId')
    const runId = readString(data, 'run_id') || readString(data, 'runId')
    const stepIndex = readNumber(data, 'step_index') ?? readNumber(data, 'stepIndex')
    if (conversationId) eventDetail.conversationId = conversationId
    if (operationId) eventDetail.operationId = operationId
    if (runId) eventDetail.runId = runId
    if (stepIndex !== undefined) eventDetail.stepIndex = stepIndex
    if (hasFinalField) eventDetail.isFinal = isFinal
    if (generationId) eventDetail.generationId = generationId
    if (sequence !== undefined) eventDetail.sequence = sequence
    const durationMs = readNumber(data, 'duration_ms') ?? readNumber(data, 'durationMs')
    if (durationMs !== undefined && durationMs > 0) {
      eventDetail.durationMs = Math.round(durationMs)
    }
    if (!petLinkEnabled) {
      eventDetail.petLinkEnabled = false
    }
    if (segmentText) {
      eventDetail.text = segmentText
    }
    const visemeCues = normalizeVisemeCues(isRecord(data) ? data.visemes : undefined)
    if (petLinkEnabled && visemeCues.length > 0) {
      eventDetail.visemeCues = visemeCues
    }
    if (petLinkEnabled && chunkIndex === 0 && pendingSentenceEmotionCues.length > 0) {
      const matchingCues = sequence === undefined
        ? pendingSentenceEmotionCues
        : pendingSentenceEmotionCues
            .filter((cue) => cue.sentenceIndex === sequence)
            .map((cue) => ({ ...cue, sentenceIndex: 0 }))
      if (matchingCues.length > 0) eventDetail.sentenceEmotionCues = [...matchingCues]
    }
    if (pcmAudio) {
      window.dispatchEvent(new CustomEvent('pet:tts-play-pcm', {
        detail: { ...eventDetail, ...pcmAudio },
      }))
    } else if (audioUrl) {
      window.dispatchEvent(new CustomEvent('pet:tts-play-url', {
        detail: { ...eventDetail, audio_url: audioUrl },
      }))
    }
    if (isFinal) pendingSentenceEmotionCues = []
    if (streamComplete) {
      window.dispatchEvent(new CustomEvent('pet:tts-stream-complete', {
        detail: { generationId: generationId || undefined },
      }))
      completeRuntimeRequest(runtime, requestId)
    }
  }

  return {
    handleAudioStarted,
    handleAudioProgress,
    handleAudioEnded,
    handlePetControl,
    handleTtsAudio,
    stopTtsPlaybackState,
    rememberBlockedTtsGeneration,
    blockActivePlayback: () => {
      if (activePlaybackGenerationId) rememberBlockedTtsGeneration(activePlaybackGenerationId)
    },
    clearBlockedGenerations: () => blockedTtsGenerations.clear(),
    clearSentenceEmotionCues: () => { pendingSentenceEmotionCues = [] },
  }
}
