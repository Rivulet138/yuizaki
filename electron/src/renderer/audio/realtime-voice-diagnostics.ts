import type {
  RealtimeVoiceComfortSignal,
  RealtimeVoiceComfortSignalSource,
  RealtimeVoiceEventMap,
  RealtimeVoiceScope,
} from './realtime-voice-contract'
import { REALTIME_COMFORT_SIGNALS, REALTIME_COMFORT_SIGNAL_SOURCES } from './realtime-voice-server-events'

export function createComfortObservation(
  signal: RealtimeVoiceComfortSignal,
  source: RealtimeVoiceComfortSignalSource,
  confidence: number,
  durationMs?: number,
): Omit<RealtimeVoiceEventMap['comfort-signal'], keyof RealtimeVoiceScope> {
  if (!REALTIME_COMFORT_SIGNALS.has(signal) || !REALTIME_COMFORT_SIGNAL_SOURCES.has(source)) {
    throw new Error('Realtime comfort signal is invalid')
  }
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new Error('Realtime comfort signal confidence is invalid')
  }
  if (durationMs !== undefined && (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > 120_000)) {
    throw new Error('Realtime comfort signal duration is invalid')
  }
  return {
    signal,
    source,
    confidence,
    ...(durationMs === undefined ? {} : { durationMs }),
  }
}

export function elapsedSinceSpeechEnd(speechEndedAt: number | null): number | null {
  return speechEndedAt === null ? null : Math.max(0, performance.now() - speechEndedAt)
}
