import type { PetControlContextPayload } from '@/../shared/types'
import { RealtimeOutputAudioController } from './realtime-output-audio'
import { RealtimeServerIdentityState } from './realtime-server-identity-state'
import { REALTIME_AGENT_TOOL_NAME } from './realtime-agent-protocol'
import { RealtimeAgentDelegation } from './realtime-agent-delegation'
import { RealtimeVoiceConnectionLifecycle } from './realtime-voice-connection-lifecycle'
import { createComfortObservation, elapsedSinceSpeechEnd } from './realtime-voice-diagnostics'
import * as turnLifecycle from './realtime-voice-turn'

import type {
  PendingInputCommit,
  RealtimeVoiceListener,
  RealtimeVoiceStatus,
  RealtimeVoiceScope,
  RealtimeVoiceComfortSignal,
  RealtimeVoiceComfortSignalSource,
  RealtimeVoiceSessionOptions,
  RealtimeVoiceEventMap,
} from './realtime-voice-contract'
import { isRecord, readString } from './realtime-voice-transport'
import { handleRealtimeServerEvent } from './realtime-voice-server-events'
export type {
  RealtimeVoiceStatus,
  RealtimeVoiceScope,
  RealtimeVoiceTurn,
  RealtimeVoiceComfortSignal,
  RealtimeVoiceComfortSignalSource,
  RealtimeVoiceSessionOptions,
  RealtimeVoiceEventMap,
} from './realtime-voice-contract'

const MIN_PUSH_TO_TALK_MS = 120
const INTERRUPT_ACK_FALLBACK_MS = 250
const MAX_COMPLETED_TOOL_CALL_IDS = 128

export class RealtimeVoiceSession {
  private status: RealtimeVoiceStatus = 'idle'
  private readonly outputAudio = new RealtimeOutputAudioController({
    currentScope: () => this.currentScope(),
    currentOperationEpoch: () => this.operationEpoch,
    emitLipSyncLevel: (payload) => this.emit('lip-sync-level', payload),
    emitPlaybackEnd: () => this.emit('playback-end', {}),
    emitPlaybackRecovery: (payload) => this.emit('playback-recovery', payload),
  })
  private readonly connection = new RealtimeVoiceConnectionLifecycle({
    disposeConnection: () => this.disposeConnection(),
    setStatus: (status) => this.setStatus(status),
    setConnectionIdentity: (identity) => {
      this.audioInputDeviceId = identity.audioInputDeviceId
      this.workspaceId = identity.workspaceId
      this.sessionId = identity.sessionId
      this.model = identity.model
      this.agentModel = identity.agentModel
    },
    outputAudio: this.outputAudio,
    handleServerEvent: (raw) => this.handleServerEvent(raw),
    setPressStartedAt: (startedAt) => { this.pressStartedAt = startedAt },
    emitConnect: ({ elapsedMs }) => this.emit('connect', { ...this.currentScope(), elapsedMs }),
    emitError: (message) => this.emit('error', { message, fatal: true }),
  })
  private listeners = new Map<keyof RealtimeVoiceEventMap, Set<(payload: never) => void>>()
  private pressStartedAt: number | null = null
  private speechEndedAt: number | null = null
  private interruptStartedAt: number | null = null
  private interruptAckTimer: number | null = null
  private interruptAckPromise: Promise<void> | null = null
  private resolveInterruptAck: (() => void) | null = null
  private responseActive = false
  private playbackReported = false
  private inputTranscript = ''
  private inputTranscriptStableReported = false
  private assistantTranscript = ''
  private assistantDeltaText = ''
  private responseDone = false
  private finalizeTimer: number | null = null
  private model = ''
  private workspaceId = ''
  private sessionId = ''
  private agentModel = ''
  private operationEpoch = 0
  private currentTurnId = turnLifecycle.createTurnId()
  private currentGenerationId = turnLifecycle.createTurnId()
  private currentRequestId = ''
  private eventSequence = 0
  private currentInterruptionEpoch = 0
  private currentTurnCancelled = false
  private readonly serverIdentities = new RealtimeServerIdentityState()
  private pendingInputCommits: PendingInputCommit[] = []
  // Provider commit errors can arrive after an interrupted turn has already
  // been replaced. Keep retired identities as tombstones so an unscoped
  // late error cannot consume the newer turn's pending commit.
  private retiredInputCommits: PendingInputCommit[] = []
  private petControlContext: PetControlContextPayload | null = null
  private completedToolCallIds = new Set<string>()
  private readonly agentDelegation = new RealtimeAgentDelegation({
    context: () => ({
      operationEpoch: this.operationEpoch,
      workspaceId: this.workspaceId,
      sessionId: this.sessionId,
      currentTurnId: this.currentTurnId,
      currentGenerationId: this.currentGenerationId,
      currentInterruptionEpoch: this.currentInterruptionEpoch,
      currentTurnCancelled: this.currentTurnCancelled,
      inputTranscript: this.inputTranscript,
      agentModel: this.agentModel,
      agentMcpEnabled: this.agentMcpEnabled,
      agentWebSearchEnabled: this.agentWebSearchEnabled,
      petControlContext: this.petControlContext,
    }),
    isConnected: () => this.isConnected(),
    nextSequence: () => this.nextSequence(),
    emit: (event, payload) => this.emit(event, payload),
    sendEvent: (payload) => this.sendEvent(payload),
    setActionEnvelope: (value) => { this.delegatedActionEnvelope = value },
    clearAssistantTranscript: () => {
      this.assistantTranscript = ''
      this.assistantDeltaText = ''
    },
    requestFollowupResponse: () => this.requestAgentFollowupResponse(),
  })
  private delegatedActionEnvelope: unknown
  private agentMcpEnabled = true
  private agentWebSearchEnabled = false
  private voiceMode: 'push-to-talk' | 'continuous' = 'push-to-talk'
  private audioInputDeviceId = ''
  private speechStartedAt: number | null = null
  private bargeInCandidateStartedAt: number | null = null
  private bargeInCandidateTimer: number | null = null

  // The provider reducer and turn workflow operate on the same session state.
  private get turnHost(): turnLifecycle.RealtimeVoiceTurnHost {
    return this as unknown as turnLifecycle.RealtimeVoiceTurnHost
  }

  private get audioElement(): HTMLAudioElement | null {
    return this.connection.audio
  }

  on<K extends keyof RealtimeVoiceEventMap>(
    event: K,
    listener: RealtimeVoiceListener<K>,
  ): () => void {
    const listeners = this.listeners.get(event) ?? new Set()
    listeners.add(listener as (payload: never) => void)
    this.listeners.set(event, listeners)
    return () => listeners.delete(listener as (payload: never) => void)
  }

  getStatus(): RealtimeVoiceStatus {
    return this.status
  }

  isConnected(): boolean {
    return this.connection.isConnected()
  }

  isConnectedFor(options: { workspaceId: string; sessionId: string; voiceMode?: 'push-to-talk' | 'continuous'; audioInputDeviceId?: string }): boolean {
    return this.isConnected()
      && this.workspaceId === options.workspaceId
      && this.sessionId === options.sessionId
      && (options.voiceMode === undefined || this.voiceMode === options.voiceMode)
      && (options.audioInputDeviceId === undefined || this.audioInputDeviceId === (options.audioInputDeviceId.trim() || ''))
  }

  getCurrentTurnIdentity(): Pick<RealtimeVoiceScope, 'turnId' | 'generationId' | 'requestId' | 'interruptionEpoch'> {
    return {
      turnId: this.currentTurnId,
      generationId: this.currentGenerationId,
      requestId: this.currentRequestId,
      interruptionEpoch: this.currentInterruptionEpoch,
    }
  }

  /**
   * Publish an explicit transcript-free comfort observation from a local VAD
   * or classifier. This method only emits an event; persistence belongs to the
   * renderer bridge so a diagnostics outage cannot interrupt the voice path.
   */
  reportComfortSignal(
    signal: RealtimeVoiceComfortSignal,
    source: RealtimeVoiceComfortSignalSource,
    confidence: number,
    durationMs?: number,
  ): void {
    const observation = createComfortObservation(signal, source, confidence, durationMs)
    this.emit('comfort-signal', { ...this.currentScope(), ...observation })
  }

  async connect(options: RealtimeVoiceSessionOptions): Promise<void> {
    const voiceMode = options.voiceMode === 'continuous' ? 'continuous' : 'push-to-talk'
    this.petControlContext = options.petControlContext ?? null
    if (
      this.isConnectedFor({ ...options, voiceMode })
    ) return
    if (this.connection.inFlight) return this.connection.inFlight
    this.agentMcpEnabled = options.mcpEnabled !== false
    this.agentWebSearchEnabled = options.webSearchEnabled === true
    this.voiceMode = voiceMode

    return this.connection.connect(options, voiceMode, options.vadEagerness ?? 'auto')
  }

  async startPushToTalk(options: RealtimeVoiceSessionOptions): Promise<void> {
    await this.connect(options)
    this.outputAudio.resume()
    if (this.responseActive) {
      this.interrupt()
    }
    await this.waitForInterruptAcknowledgement()
    if (this.finalizeTimer !== null) {
      throw new Error('Previous realtime transcript is still finalizing')
    }
    this.currentInterruptionEpoch = options.interruptionEpoch ?? 0
    this.petControlContext = options.petControlContext ?? this.petControlContext
    this.resetTurn()
    this.sendEvent({ type: 'input_audio_buffer.clear' })
    const track = this.connection.microphone?.getAudioTracks()[0]
    if (!track) throw new Error('Realtime microphone track is unavailable')
    track.enabled = true
    this.pressStartedAt = performance.now()
    this.setStatus('recording')
    if (this.voiceMode === 'continuous') return
  }

  isContinuousMode(): boolean {
    return this.voiceMode === 'continuous'
  }

  isMicrophoneActive(): boolean {
    return this.connection.microphone?.getAudioTracks().some(track => track.enabled && track.readyState !== 'ended') === true
  }

  stopContinuous(): void {
    if (this.voiceMode !== 'continuous') return
    this.clearBargeInCandidate()
    const track = this.connection.microphone?.getAudioTracks()[0]
    if (track) track.enabled = false
    this.pressStartedAt = null
    this.speechStartedAt = null
    this.sendEvent({ type: 'input_audio_buffer.clear' })
    this.setStatus('ready')
  }

  stopPushToTalk(): boolean {
    if (this.pressStartedAt === null) return false
    if (this.voiceMode === 'continuous') {
      this.setStatus('recording')
      return false
    }
    const track = this.connection.microphone?.getAudioTracks()[0]
    if (track) track.enabled = false
    const elapsedMs = Math.max(0, performance.now() - this.pressStartedAt)
    this.pressStartedAt = null
    this.speechEndedAt = performance.now()
    this.emit('speech-end', { ...this.currentScope(), elapsedMs })
    if (elapsedMs < MIN_PUSH_TO_TALK_MS) {
      this.sendEvent({ type: 'input_audio_buffer.clear' })
      this.setStatus('ready')
      return false
    }
    const commitEventId = turnLifecycle.createTurnId()
    this.pendingInputCommits.push({
      commitEventId,
      generationId: this.currentGenerationId,
      turnId: this.currentTurnId,
      requestId: this.currentRequestId,
      interruptionEpoch: this.currentInterruptionEpoch,
    })
    this.sendEvent({ type: 'input_audio_buffer.commit', event_id: commitEventId })
    this.sendEvent({
      type: 'response.create',
      response: {
        output_modalities: ['audio'],
        metadata: {
          source: 'yuizaki_push_to_talk',
          envelope_version: 1,
          generation_id: this.currentGenerationId,
          turn_id: this.currentTurnId,
          request_id: this.currentRequestId,
          interruption_epoch: this.currentInterruptionEpoch,
        },
      },
    })
    this.responseActive = true
    this.setStatus('responding')
    return true
  }

  interrupt(): void {
    if (!this.isConnected()) return
    if (this.interruptStartedAt !== null) return
    this.clearBargeInCandidate()
    for (const pending of this.pendingInputCommits) pending.retired = true
    this.operationEpoch += 1
    this.currentTurnCancelled = true
    this.agentDelegation.abortPendingToolCalls()
    this.clearInterruptAckTimer()
    this.interruptStartedAt = performance.now()
    this.interruptAckPromise = new Promise((resolve) => {
      this.resolveInterruptAck = resolve
    })
    this.sendEvent({ type: 'response.cancel' })
    this.emit('provider-cancel', { ...this.currentScope(), elapsedMs: Math.max(0, performance.now() - this.interruptStartedAt) })
    this.sendEvent({ type: 'output_audio_buffer.clear' })
    this.responseActive = false
    this.audioElement?.pause()
    this.emit('playback-stop', { ...this.currentScope(), elapsedMs: Math.max(0, performance.now() - this.interruptStartedAt) })
    this.outputAudio.stop()
    this.setStatus('interrupting')
    this.interruptAckTimer = window.setTimeout(() => {
      this.interruptAckTimer = null
      this.acknowledgeInterrupt()
    }, INTERRUPT_ACK_FALLBACK_MS)
  }

  close(): void {
    this.disposeConnection()
    this.setStatus('closed')
  }

  private handleServerEvent(raw: unknown): void {
    handleRealtimeServerEvent.call(this.turnHost, raw)
  }

  private handleCompletedResponse(value: unknown): boolean {
    if (this.currentTurnCancelled) return false
    if (!isRecord(value) || value.status !== 'completed' || !Array.isArray(value.output)) return false
    let handled = false
    const calls: Array<{ callId: string; arguments: unknown }> = []
    for (const item of value.output) {
      if (
        !isRecord(item)
        || item.type !== 'function_call'
        || (item.status !== undefined && item.status !== 'completed')
      ) continue
      const callId = readString(item.call_id).trim()
      const name = readString(item.name).trim()
      if (!callId || name !== REALTIME_AGENT_TOOL_NAME) continue
      handled = true
      if (this.completedToolCallIds.has(callId)) continue
      while (this.completedToolCallIds.size >= MAX_COMPLETED_TOOL_CALL_IDS) {
        const oldestCallId = this.completedToolCallIds.values().next().value
        if (oldestCallId === undefined) break
        this.completedToolCallIds.delete(oldestCallId)
      }
      this.completedToolCallIds.add(callId)
      calls.push({ callId, arguments: item.arguments })
    }
    if (calls.length > 0) void this.agentDelegation.delegateAgentCalls(calls)
    return handled
  }

  private requestAgentFollowupResponse(): void {
    this.responseDone = false
    this.assistantTranscript = ''
    this.assistantDeltaText = ''
    this.sendEvent({
      type: 'response.create',
      response: {
        output_modalities: ['audio'],
        metadata: {
          source: 'yuizaki_agent_delegation',
          envelope_version: 1,
          generation_id: this.currentGenerationId,
          turn_id: this.currentTurnId,
          request_id: this.currentRequestId,
          interruption_epoch: this.currentInterruptionEpoch,
        },
      },
    })
    this.responseActive = true
    this.setStatus('responding')
  }

  private elapsedSinceSpeechEnd(): number | null {
    return elapsedSinceSpeechEnd(this.speechEndedAt)
  }

  private reportPlaybackStart(): void {
    if (this.playbackReported) return
    this.playbackReported = true
    const elapsedMs = this.elapsedSinceSpeechEnd()
    if (elapsedMs !== null) this.emit('playback-start', { ...this.currentScope(), elapsedMs })
  }

  private scheduleFinalizeTurn(): void {
    turnLifecycle.scheduleFinalizeTurn.call(this.turnHost)
  }

  private maybeFinalizeTurn(): void {
    turnLifecycle.maybeFinalizeTurn.call(this.turnHost)
  }

  private resetTurn(): void {
    turnLifecycle.resetTurn.call(this.turnHost)
  }

  private startBargeInCandidate(startedAt: number): void {
    turnLifecycle.startBargeInCandidate.call(this.turnHost, startedAt)
  }

  private beginContinuousSpeech(startedAt: number, emitStart = true): void {
    turnLifecycle.beginContinuousSpeech.call(this.turnHost, startedAt, emitStart)
  }

  private clearBargeInCandidate(): void {
    turnLifecycle.clearBargeInCandidate.call(this.turnHost)
  }

  private settleEmptyInputTurn(commitEventId?: string): void {
    turnLifecycle.settleEmptyInputTurn.call(this.turnHost, commitEventId)
  }

  private rememberRetiredInputCommit(commit: PendingInputCommit): void {
    turnLifecycle.rememberRetiredInputCommit.call(this.turnHost, commit)
  }

  private acceptCreatedResponse(value: unknown): boolean {
    return this.serverIdentities.acceptCreatedResponse(value, this.currentScope(), this.voiceMode === 'continuous')
  }

  private currentScope(): RealtimeVoiceScope {
    return {
      workspaceId: this.workspaceId,
      sessionId: this.sessionId,
      interruptionEpoch: this.currentInterruptionEpoch,
      turnId: this.currentTurnId,
      generationId: this.currentGenerationId,
      requestId: this.currentRequestId,
      sequence: this.nextSequence(),
      envelopeVersion: 1,
    }
  }

  private nextSequence(): number {
    this.eventSequence += 1
    return this.eventSequence
  }

  private sendEvent(payload: Record<string, unknown>): void {
    this.connection.sendEvent(payload)
  }

  private setStatus(status: RealtimeVoiceStatus): void {
    if (this.status === status) return
    this.status = status
    this.emit('status', { status })
  }

  private clearInterruptAckTimer(): void {
    if (this.interruptAckTimer === null) return
    window.clearTimeout(this.interruptAckTimer)
    this.interruptAckTimer = null
  }

  private acknowledgeInterrupt(): void {
    if (this.interruptStartedAt === null) return
    this.clearInterruptAckTimer()
    const elapsedMs = Math.max(0, performance.now() - this.interruptStartedAt)
    this.interruptStartedAt = null
    const resolve = this.resolveInterruptAck
    this.resolveInterruptAck = null
    this.interruptAckPromise = null
    resolve?.()
    if (this.status === 'interrupting') this.setStatus('ready')
    this.emit('interrupt-ack', { ...this.currentScope(), elapsedMs })
  }

  private async waitForInterruptAcknowledgement(): Promise<void> {
    if (this.interruptAckPromise) await this.interruptAckPromise
  }

  private reportEmptyInput(): void {
    const elapsedMs = this.elapsedSinceSpeechEnd()
    if (elapsedMs !== null) this.emit('empty-input', { ...this.currentScope(), elapsedMs })
  }

  private emit<K extends keyof RealtimeVoiceEventMap>(
    event: K,
    payload: RealtimeVoiceEventMap[K],
  ): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(payload as never)
    }
  }

  private disposeConnection(): void {
    this.operationEpoch += 1
    this.agentDelegation.abortPendingToolCalls()
    this.clearBargeInCandidate()
    this.clearInterruptAckTimer()
    this.interruptStartedAt = null
    this.resolveInterruptAck?.()
    this.resolveInterruptAck = null
    this.interruptAckPromise = null
    this.completedToolCallIds.clear()
    this.connection.clearDisconnectTimer()
    if (this.finalizeTimer !== null) {
      window.clearTimeout(this.finalizeTimer)
      this.finalizeTimer = null
    }
    this.connection.dispose()
    this.pressStartedAt = null
    this.speechStartedAt = null
    this.agentModel = ''
    this.petControlContext = null
    this.agentMcpEnabled = true
    this.agentWebSearchEnabled = false
    this.audioInputDeviceId = ''
    this.responseActive = false
    this.resetTurn()
    this.serverIdentities.clearRetired()
    this.pendingInputCommits = []
    this.retiredInputCommits = []
  }
}

export const realtimeVoiceSession = new RealtimeVoiceSession()
