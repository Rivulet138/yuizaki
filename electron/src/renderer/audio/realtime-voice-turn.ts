import type { PendingInputCommit } from './realtime-voice-contract'
import type { RealtimeVoiceServerEventHost } from './realtime-voice-server-events'

export interface RealtimeVoiceTurnHost extends RealtimeVoiceServerEventHost {
  finalizeTimer: number | null
  model: string
  workspaceId: string
  sessionId: string
  delegatedActionEnvelope: unknown
  eventSequence: number
  retiredInputCommits: PendingInputCommit[]
  nextSequence: () => number
  interrupt: () => void
  reportEmptyInput: () => void
}

// Keep a short tail for provider transcript ordering without adding a full
// second of dead air after audio has already finished.
const TRANSCRIPT_GRACE_MS = 600
const CONTINUOUS_BARGE_IN_CONFIRM_MS = 160
export const createTurnId = () => `rt_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`

export function scheduleFinalizeTurn(this: RealtimeVoiceTurnHost): void {
  if (this.finalizeTimer !== null) window.clearTimeout(this.finalizeTimer)
  this.finalizeTimer = window.setTimeout(() => {
    this.finalizeTimer = null
    finalizeTurn.call(this)
  }, TRANSCRIPT_GRACE_MS)
  this.maybeFinalizeTurn()
}

export function maybeFinalizeTurn(this: RealtimeVoiceTurnHost): void {
  if (!this.responseDone || !this.inputTranscript.trim() || !this.assistantTranscript.trim()) return
  finalizeTurn.call(this)
}

function finalizeTurn(this: RealtimeVoiceTurnHost): void {
  if (this.currentTurnCancelled) return
  const userText = this.inputTranscript.trim()
  const assistantText = (this.assistantTranscript || this.assistantDeltaText).trim()
  if (!userText || !assistantText) return
  if (this.finalizeTimer !== null) {
    window.clearTimeout(this.finalizeTimer)
    this.finalizeTimer = null
  }
  this.emit('turn-complete', {
    turnId: this.currentTurnId,
    generationId: this.currentGenerationId,
    requestId: this.currentRequestId,
    sequence: this.nextSequence(),
    envelopeVersion: 1,
    userText,
    assistantText,
    model: this.model,
    elapsedMs: this.elapsedSinceSpeechEnd() ?? 0,
    workspaceId: this.workspaceId,
    sessionId: this.sessionId,
    interruptionEpoch: this.currentInterruptionEpoch,
    ...(this.delegatedActionEnvelope !== undefined
      ? { actionEnvelope: this.delegatedActionEnvelope }
      : {}),
  })
  this.resetTurn()
}

export function resetTurn(this: RealtimeVoiceTurnHost): void {
  this.clearBargeInCandidate()
  this.serverIdentities.retireCurrent()
  if (this.finalizeTimer !== null) {
    window.clearTimeout(this.finalizeTimer)
    this.finalizeTimer = null
  }
  this.inputTranscript = ''
  this.inputTranscriptStableReported = false
  this.assistantTranscript = ''
  this.assistantDeltaText = ''
  this.responseDone = false
  this.currentTurnCancelled = false
  this.playbackReported = false
  this.speechEndedAt = null
  this.speechStartedAt = null
  this.delegatedActionEnvelope = undefined
  this.currentTurnId = createTurnId()
  this.currentGenerationId = createTurnId()
  this.currentRequestId = `voice_${this.currentGenerationId}`
  this.eventSequence = 0
}

export function startBargeInCandidate(this: RealtimeVoiceTurnHost, startedAt: number): void {
  if (this.bargeInCandidateTimer !== null) return
  this.bargeInCandidateStartedAt = startedAt
  this.emit('speech-start', {
    ...this.currentScope(),
    elapsedMs: this.speechEndedAt === null ? 0 : Math.max(0, startedAt - this.speechEndedAt),
  })
  this.bargeInCandidateTimer = window.setTimeout(() => {
    const candidateStartedAt = this.bargeInCandidateStartedAt
    this.bargeInCandidateTimer = null
    this.bargeInCandidateStartedAt = null
    if (candidateStartedAt === null) return
    if (this.responseActive || this.outputAudio.isActive) {
      this.interrupt()
      this.resetTurn()
    } else if (this.responseDone || this.currentTurnCancelled) {
      this.resetTurn()
    }
    this.beginContinuousSpeech(candidateStartedAt, false)
  }, CONTINUOUS_BARGE_IN_CONFIRM_MS)
}

export function beginContinuousSpeech(this: RealtimeVoiceTurnHost, startedAt: number, emitStart = true): void {
  this.speechStartedAt = startedAt
  if (emitStart) {
    this.emit('speech-start', {
      ...this.currentScope(),
      elapsedMs: this.speechEndedAt === null ? 0 : Math.max(0, startedAt - this.speechEndedAt),
    })
  }
  this.setStatus('recording')
}

export function clearBargeInCandidate(this: RealtimeVoiceTurnHost): void {
  if (this.bargeInCandidateTimer !== null) {
    window.clearTimeout(this.bargeInCandidateTimer)
    this.bargeInCandidateTimer = null
  }
  this.bargeInCandidateStartedAt = null
}

export function settleEmptyInputTurn(this: RealtimeVoiceTurnHost, commitEventId?: string): void {
  if (commitEventId) {
    const retiredIndex = this.retiredInputCommits.findIndex(item => item.commitEventId === commitEventId)
    if (retiredIndex >= 0) {
      this.retiredInputCommits.splice(retiredIndex, 1)
      return
    }
    const pendingIndex = this.pendingInputCommits.findIndex(item => item.commitEventId === commitEventId)
    if (pendingIndex < 0) return
    const [pending] = this.pendingInputCommits.splice(pendingIndex, 1)
    if (!pending) return
    if (pending.retired || pending.generationId !== this.currentGenerationId || pending.turnId !== this.currentTurnId) return
    this.responseActive = false
    this.reportEmptyInput()
    this.resetTurn()
    this.setStatus(this.voiceMode === 'continuous' ? 'recording' : 'ready')
    return
  }
  // Older providers omit error identity. Never guess while an interrupted
  // commit or more than one active commit is still in flight.
  if (this.retiredInputCommits.length > 0 || this.pendingInputCommits.length !== 1) return
  const pending = this.pendingInputCommits.shift()
  if (!pending) return
  if (pending.retired || pending.generationId !== this.currentGenerationId || pending.turnId !== this.currentTurnId) return
  this.responseActive = false
  this.reportEmptyInput()
  this.resetTurn()
  this.setStatus(this.voiceMode === 'continuous' ? 'recording' : 'ready')
}

export function rememberRetiredInputCommit(this: RealtimeVoiceTurnHost, commit: PendingInputCommit): void {
  this.retiredInputCommits.push(commit)
  while (this.retiredInputCommits.length > 16) this.retiredInputCommits.shift()
}
