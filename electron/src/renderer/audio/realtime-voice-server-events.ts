import type { RealtimeOutputAudioController } from './realtime-output-audio'
import { RealtimeServerIdentityState } from './realtime-server-identity-state'
import type {
  PendingInputCommit,
  RealtimeServerEvent,
  RealtimeVoiceComfortSignal,
  RealtimeVoiceComfortSignalSource,
  RealtimeVoiceEventMap,
  RealtimeVoiceScope,
  RealtimeVoiceStatus,
} from './realtime-voice-contract'
import { readString } from './realtime-voice-transport'

export const REALTIME_COMFORT_SIGNALS = new Set<RealtimeVoiceComfortSignal>([
  'hesitation',
  'backchannel',
  'background_speech',
])
export const REALTIME_COMFORT_SIGNAL_SOURCES = new Set<RealtimeVoiceComfortSignalSource>([
  'provider_vad',
  'local_vad',
  'classifier',
])

export interface RealtimeVoiceServerEventHost {
  voiceMode: 'push-to-talk' | 'continuous'
  responseActive: boolean
  responseDone: boolean
  currentTurnCancelled: boolean
  bargeInCandidateTimer: number | null
  bargeInCandidateStartedAt: number | null
  speechEndedAt: number | null
  speechStartedAt: number | null
  pendingInputCommits: PendingInputCommit[]
  currentGenerationId: string
  currentTurnId: string
  currentRequestId: string
  currentInterruptionEpoch: number
  inputTranscript: string
  inputTranscriptStableReported: boolean
  assistantTranscript: string
  assistantDeltaText: string
  playbackReported: boolean
  interruptStartedAt: number | null
  outputAudio: RealtimeOutputAudioController
  audioElement: HTMLAudioElement
  serverIdentities: RealtimeServerIdentityState
  emit: <K extends keyof RealtimeVoiceEventMap>(event: K, payload: RealtimeVoiceEventMap[K]) => void
  currentScope: () => RealtimeVoiceScope
  startBargeInCandidate: (startedAt: number) => void
  resetTurn: () => void
  beginContinuousSpeech: (startedAt: number, emitStart?: boolean) => void
  clearBargeInCandidate: () => void
  reportComfortSignal: (
    signal: RealtimeVoiceComfortSignal,
    source: RealtimeVoiceComfortSignalSource,
    confidence: number,
    durationMs?: number,
  ) => void
  setStatus: (status: RealtimeVoiceStatus) => void
  rememberRetiredInputCommit: (commit: PendingInputCommit) => void
  elapsedSinceSpeechEnd: () => number | null
  maybeFinalizeTurn: () => void
  acceptCreatedResponse: (value: unknown) => boolean
  reportPlaybackStart: () => void
  handleCompletedResponse: (value: unknown) => boolean
  scheduleFinalizeTurn: () => void
  acknowledgeInterrupt: () => void
  settleEmptyInputTurn: (commitEventId?: string) => void
}

export function handleRealtimeServerEvent(this: RealtimeVoiceServerEventHost, raw: unknown): void {
    let event: RealtimeServerEvent
    try {
      event = typeof raw === 'string'
        ? JSON.parse(raw) as RealtimeServerEvent
        : raw as RealtimeServerEvent
    } catch {
      return
    }
    const type = readString(event.type)
    if (this.voiceMode === 'continuous' && type === 'input_audio_buffer.speech_started') {
      const startedAt = performance.now()
      if (this.responseActive || this.outputAudio.isActive) {
        this.startBargeInCandidate(startedAt)
        return
      } else if (this.responseDone || this.currentTurnCancelled) {
        this.resetTurn()
      }
      this.beginContinuousSpeech(startedAt)
      return
    }
    if (this.voiceMode === 'continuous' && type === 'input_audio_buffer.speech_stopped') {
      if (this.bargeInCandidateTimer !== null) {
        const startedAt = this.bargeInCandidateStartedAt
        this.clearBargeInCandidate()
        if (startedAt !== null) {
          this.emit('speech-end', { ...this.currentScope(), elapsedMs: Math.max(0, performance.now() - startedAt) })
        }
        return
      }
      this.speechEndedAt = performance.now()
      this.emit('speech-end', { ...this.currentScope(), elapsedMs: this.speechStartedAt === null ? 0 : Math.max(0, this.speechEndedAt - this.speechStartedAt) })
      this.setStatus('responding')
      return
    }
    if (type === 'input_audio_buffer.comfort_signal' || type === 'comfort_signal') {
      const signal = readString(event.signal) as RealtimeVoiceComfortSignal
      const source = readString(event.source) as RealtimeVoiceComfortSignalSource
      const confidence = typeof event.confidence === 'number' ? event.confidence : Number.NaN
      const durationMs = event.duration_ms === undefined ? undefined : Number(event.duration_ms)
      if (
        REALTIME_COMFORT_SIGNALS.has(signal)
        && REALTIME_COMFORT_SIGNAL_SOURCES.has(source)
        && Number.isFinite(confidence)
        && confidence >= 0
        && confidence <= 1
        && (durationMs === undefined || (Number.isFinite(durationMs) && durationMs >= 0 && durationMs <= 120_000))
      ) {
        this.reportComfortSignal(signal, source, confidence, durationMs)
      }
      return
    }
    if (!type) return

    if (type === 'input_audio_buffer.committed') {
      const itemId = readString(event.item_id).trim()
      const pending = this.pendingInputCommits.shift()
      if (pending?.retired) this.rememberRetiredInputCommit(pending)
      if (!itemId || this.serverIdentities.isRetiredInputItem(itemId)) return
      if (this.voiceMode === 'continuous' && !pending) {
        this.serverIdentities.setCurrentInputItem(itemId)
        return
      }
      const belongsToCurrentTurn = pending
        && pending.generationId === this.currentGenerationId
        && pending.turnId === this.currentTurnId
        && pending.requestId === this.currentRequestId
        && pending.interruptionEpoch === this.currentInterruptionEpoch
      if (!belongsToCurrentTurn) {
        this.serverIdentities.retireInputItem(itemId)
        return
      }
      this.serverIdentities.setCurrentInputItem(itemId)
      return
    }

    if (type === 'conversation.item.input_audio_transcription.delta') {
      if (this.currentTurnCancelled || !this.serverIdentities.matchesCurrentInputItem(event)) return
      const delta = readString(event.delta)
      if (delta) {
        this.inputTranscript += delta
        this.emit('input-partial', { ...this.currentScope(), text: this.inputTranscript })
      }
      return
    }
    if (type === 'conversation.item.input_audio_transcription.completed') {
      if (this.currentTurnCancelled || !this.serverIdentities.matchesCurrentInputItem(event)) return
      this.inputTranscript = readString(event.transcript).trim() || this.inputTranscript.trim()
      this.emit('input-partial', { ...this.currentScope(), text: this.inputTranscript })
      if (!this.inputTranscriptStableReported && this.inputTranscript.trim()) {
        this.inputTranscriptStableReported = true
        const elapsedMs = this.elapsedSinceSpeechEnd()
        if (elapsedMs !== null) this.emit('transcript-stable', { ...this.currentScope(), elapsedMs })
      }
      this.maybeFinalizeTurn()
      return
    }
    if (type === 'response.created') {
      if (!this.acceptCreatedResponse(event.response)) return
      this.responseActive = true
      const elapsedMs = this.elapsedSinceSpeechEnd()
      if (elapsedMs !== null) this.emit('response-start', { ...this.currentScope(), elapsedMs })
      return
    }
    if (type === 'response.output_audio_transcript.delta') {
      if (this.currentTurnCancelled || !this.serverIdentities.matchesCurrentResponse(event)) return
      const delta = readString(event.delta)
      if (!delta) return
      this.assistantDeltaText += delta
      this.emit('assistant-delta', { ...this.currentScope(), text: this.assistantDeltaText, delta })
      return
    }
    if (type === 'response.output_audio_transcript.done') {
      if (this.currentTurnCancelled || !this.serverIdentities.matchesCurrentResponse(event)) return
      this.assistantTranscript = readString(event.transcript).trim() || this.assistantDeltaText.trim()
      this.maybeFinalizeTurn()
      return
    }
    if (type === 'response.output_audio.delta' && !this.playbackReported) {
      if (this.currentTurnCancelled || !this.serverIdentities.matchesCurrentResponse(event)) return
      this.outputAudio.start(this.audioElement)
      this.reportPlaybackStart()
      return
    }
    if (type === 'output_audio_buffer.started') {
      if (this.currentTurnCancelled || !this.serverIdentities.matchesCurrentResponse(event)) return
      this.outputAudio.start(this.audioElement)
      this.reportPlaybackStart()
      return
    }
    if (type === 'output_audio_buffer.stopped') {
      if (!this.serverIdentities.matchesCurrentResponse(event)) return
      this.outputAudio.stop()
      return
    }
    if (type === 'response.done') {
      if (!this.serverIdentities.matchesCurrentResponse(event)) return
      if (this.handleCompletedResponse(event.response)) {
        this.responseActive = true
        this.setStatus('responding')
        return
      }
      this.responseActive = false
      this.responseDone = true
      this.setStatus('ready')
      this.scheduleFinalizeTurn()
      return
    }
    if (type === 'output_audio_buffer.cleared' && this.interruptStartedAt !== null) {
      this.outputAudio.stop()
      this.acknowledgeInterrupt()
      return
    }
    if (type === 'error') {
      const errorRecord = event.error && typeof event.error === 'object'
        ? event.error as { message?: unknown; code?: unknown; event_id?: unknown }
        : {}
      const code = readString(errorRecord.code)
      if (code === 'input_audio_buffer_commit_empty') {
        this.settleEmptyInputTurn(readString(errorRecord.event_id).trim())
        return
      }
      this.emit('error', {
        message: readString(errorRecord.message) || 'Realtime voice returned an error',
        fatal: false,
      })
    }
  }
