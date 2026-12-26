import type { CompanionEventEnvelope, CompanionJobStatus } from '@/../shared/companion-event'
import type { PetControlContextPayload } from '@/../shared/types'
export type { CompanionEventEnvelope, CompanionJobStatus } from '@/../shared/companion-event'
export type { PetControlContextPayload } from '@/../shared/types'

export type RealtimeVoiceStatus =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'recording'
  | 'responding'
  | 'interrupting'
  | 'error'
  | 'closed'

export interface RealtimeVoiceScope {
  workspaceId: string
  sessionId: string
  interruptionEpoch: number
  /** Stable identity for the current conversational round. */
  turnId?: string
  generationId?: string
  requestId?: string
  sequence?: number
  envelopeVersion?: 1
}

export interface RealtimeVoiceTurn extends RealtimeVoiceScope {
  turnId: string
  userText: string
  assistantText: string
  model: string
  elapsedMs: number
  actionEnvelope?: unknown
}

export type RealtimeVoiceComfortSignal = 'hesitation' | 'backchannel' | 'background_speech'
export type RealtimeVoiceComfortSignalSource = 'provider_vad' | 'local_vad' | 'classifier'

export interface RealtimeVoiceSessionOptions {
  workspaceId: string
  sessionId: string
  interruptionEpoch?: number
  petControlContext?: PetControlContextPayload | null
  mcpEnabled?: boolean
  webSearchEnabled?: boolean
  voiceMode?: 'push-to-talk' | 'continuous'
  vadEagerness?: 'low' | 'medium' | 'high' | 'auto'
  audioInputDeviceId?: string
}

export interface RealtimeVoiceEventMap {
  status: { status: RealtimeVoiceStatus }
  'input-partial': RealtimeVoiceScope & { text: string }
  'assistant-delta': RealtimeVoiceScope & { text: string; delta: string }
  'turn-complete': RealtimeVoiceTurn
  connect: RealtimeVoiceScope & { elapsedMs: number }
  'speech-end': RealtimeVoiceScope & { elapsedMs: number }
  'speech-start': RealtimeVoiceScope & { elapsedMs: number }
  'transcript-stable': RealtimeVoiceScope & { elapsedMs: number }
  /** The provider rejected an input commit because it contained no ASR text. */
  'empty-input': RealtimeVoiceScope & { elapsedMs: number }
  'response-start': RealtimeVoiceScope & { elapsedMs: number }
  'playback-start': RealtimeVoiceScope & { elapsedMs: number }
  'playback-end': Record<string, never>
  'playback-stop': RealtimeVoiceScope & { elapsedMs: number }
  'playback-recovery': RealtimeVoiceScope & { elapsedMs: number; ok: boolean; recovered: boolean; recoveryLatencyMs: number; playbackUnderruns: number }
  'provider-cancel': RealtimeVoiceScope & { elapsedMs: number }
  'lip-sync-level': { level: number; active: boolean }
  'interrupt-ack': RealtimeVoiceScope & { elapsedMs: number }
  'comfort-signal': RealtimeVoiceScope & {
    signal: RealtimeVoiceComfortSignal
    source: RealtimeVoiceComfortSignalSource
    confidence: number
    durationMs?: number
  }
  'agent-result': RealtimeVoiceScope & { callId: string; turnId: string; reply: string; petControl?: unknown; actionEnvelope?: unknown }
  'companion-event': CompanionEventEnvelope
  error: { message: string; fatal: boolean }
}

export interface ClientSecretResponse {
  client_secret: string
  expires_at?: number | null
  model: string
  voice: string
  agent_model?: string
  workspace_id: string
  session_id: string
}

export type RealtimeServerEvent = {
  type?: unknown
  event_id?: unknown
  delta?: unknown
  transcript?: unknown
  response?: unknown
  response_id?: unknown
  item_id?: unknown
  error?: unknown
  signal?: unknown
  source?: unknown
  confidence?: unknown
  duration_ms?: unknown
}

export interface PendingRealtimeAgentJob {
  controller: AbortController
  turnId: string
  jobId: string
  requestId: string
  workspaceId: string
  sessionId: string
  interruptionEpoch: number
  revision: number
}

export interface PendingInputCommit {
  commitEventId: string
  generationId: string
  turnId: string
  requestId: string
  interruptionEpoch: number
  retired?: boolean
}

export type RealtimeVoiceListener<K extends keyof RealtimeVoiceEventMap> =
  (payload: RealtimeVoiceEventMap[K]) => void

