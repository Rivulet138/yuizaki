import { systemClient } from '@/api/client'
import { realtimeVoiceSession, type RealtimeVoiceEventMap } from '@/audio/realtime-voice'
import { RealtimeVoiceEventBridge } from '../runtime/realtimeVoiceEventBridge'

export function useVoiceConversationDiagnostics(
  isMounted: () => boolean,
  isCurrentRealtimeScope: (scope: { workspaceId: string; sessionId: string; interruptionEpoch: number }) => boolean,
) {
  let diagnosticsRunId: string | null = null
  let diagnosticsRunPromise: Promise<void> | null = null
  let diagnosticsRunGeneration = 0
  const realtimeEventBridge = new RealtimeVoiceEventBridge(realtimeVoiceSession, (sample) => {
    if (!isMounted()) return
    const runId = sample.runId
    if (!runId) return
    if (sample.scope && !isCurrentRealtimeScope(sample.scope)) return
    // Persist only bounded timing/recovery metadata; never send transcript or audio.
    void systemClient.recordVoiceDiagnosticSample({
      stage: sample.stage,
      latency_ms: sample.latencyMs,
      ok: sample.ok,
      recovered: sample.recovered,
      recovery_latency_ms: sample.recoveryLatencyMs,
      playback_underruns: sample.playbackUnderruns,
      run_id: runId,
    }).catch(() => undefined)
    if (sample.stage === 'interruption' || sample.stage === 'interrupt_ack') {
      void systemClient.recordVoiceComfort({
        scenario: 'deliberate_interrupt',
        run_id: runId,
        ...(sample.stage === 'interruption'
          ? { stop_audio_latency_ms: sample.latencyMs }
          : { interrupt_ack_latency_ms: sample.latencyMs }),
      }).catch(() => undefined)
    }
  })

  const createDiagnosticsRunId = (): string =>
    `voice-ui-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`

  const beginDiagnosticsRun = async (): Promise<void> => {
    const generation = ++diagnosticsRunGeneration
    const nextRunId = createDiagnosticsRunId()
    diagnosticsRunId = nextRunId
    realtimeEventBridge.setDiagnosticRunId(nextRunId)
    try {
      const result = await systemClient.beginVoiceDiagnosticsRun(nextRunId)
      if (generation !== diagnosticsRunGeneration || result.run_id !== nextRunId) return
    } catch (error) {
      if (generation === diagnosticsRunGeneration) {
        diagnosticsRunId = null
        realtimeEventBridge.setDiagnosticRunId(null)
      }
      console.debug('[VoiceBridge] diagnostics run unavailable:', error)
    }
  }

  const queueDiagnosticsRun = (): Promise<void> => {
    const task = beginDiagnosticsRun()
    const trackedTask = task.finally(() => {
      if (diagnosticsRunPromise === trackedTask) diagnosticsRunPromise = null
    })
    diagnosticsRunPromise = trackedTask
    return trackedTask
  }

  const ensureRun = async (): Promise<void> => {
    if (diagnosticsRunId) return
    if (!diagnosticsRunPromise) queueDiagnosticsRun()
    await diagnosticsRunPromise
  }

  const rotateRun = async (): Promise<void> => {
    clearRun()
    const previousRun = diagnosticsRunPromise
    if (previousRun) await previousRun
    if (!isMounted()) return
    await queueDiagnosticsRun()
  }

  const clearRun = () => {
    diagnosticsRunGeneration += 1
    diagnosticsRunId = null
    realtimeEventBridge.setDiagnosticRunId(null)
  }

  const recordEmptyInput = () => {
    const runId = diagnosticsRunId
    if (!runId) return
    void systemClient.recordVoiceComfort({
      scenario: 'empty_asr',
      continuous_turn_completed: false,
      run_id: runId,
    }).catch(() => undefined)
  }

  const recordComfortSignal = (payload: RealtimeVoiceEventMap['comfort-signal']) => {
    // Comfort observations are session-scoped just like transcripts. A
    // delayed signal from a closed/replaced realtime session must not
    // contaminate the current run's comfort metrics.
    if (!isMounted() || !isCurrentRealtimeScope(payload)) return
    const { signal, source, confidence, durationMs } = payload
    const runId = diagnosticsRunId
    if (!runId) return
    void systemClient.recordVoiceComfortSignal({
      signal,
      source,
      confidence,
      ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
      run_id: runId,
    }).catch(() => undefined)
  }

  const recordFirstAudio = (runId: string, elapsedMs: number) => {
    void systemClient.recordVoiceComfort({
      scenario: 'first_audio',
      first_audio_latency_ms: elapsedMs,
      run_id: runId,
    }).catch(() => undefined)
  }

  return {
    realtimeEventBridge,
    get runId() { return diagnosticsRunId },
    ensureRun,
    rotateRun,
    clearRun,
    recordEmptyInput,
    recordComfortSignal,
    recordFirstAudio,
  }
}
