interface RealtimeOutputScope {
  workspaceId: string
  sessionId: string
  interruptionEpoch: number
  turnId?: string
  generationId?: string
  requestId?: string
}

interface RealtimeOutputAudioCallbacks {
  currentScope: () => RealtimeOutputScope
  currentOperationEpoch: () => number
  emitLipSyncLevel: (payload: { level: number; active: boolean }) => void
  emitPlaybackEnd: () => void
  emitPlaybackRecovery: (payload: RealtimeOutputScope & {
    elapsedMs: number
    ok: boolean
    recovered: boolean
    recoveryLatencyMs: number
    playbackUnderruns: number
  }) => void
}

const ANALYSIS_INTERVAL_MS = 33
const ANALYSIS_KEEPALIVE_MS = 120
const ANALYSIS_FFT_SIZE = 256

export class RealtimeOutputAudioController {
  private audioContext: AudioContext | null = null
  private audioSource: MediaStreamAudioSourceNode | null = null
  private analyser: AnalyserNode | null = null
  private samples: Float32Array<ArrayBuffer> | null = null
  private analysisFrame: number | null = null
  private lipSyncActive = false
  private levelReportedAt = 0
  private levelReported = 0
  private sampledAt = 0
  private playbackRecoveryInFlight = false

  constructor(private readonly callbacks: RealtimeOutputAudioCallbacks) {}

  get isActive(): boolean {
    return this.lipSyncActive
  }

  resume(): void {
    void this.audioContext?.resume().catch(() => undefined)
  }

  attach(stream: MediaStream): void {
    this.dispose()
    if (typeof window.AudioContext !== 'function') return
    try {
      const context = new AudioContext({ latencyHint: 'interactive' })
      const source = context.createMediaStreamSource(stream)
      const analyser = context.createAnalyser()
      analyser.fftSize = ANALYSIS_FFT_SIZE
      source.connect(analyser)
      this.audioContext = context
      this.audioSource = source
      this.analyser = analyser
      this.samples = new Float32Array(analyser.fftSize)
    } catch (error) {
      console.debug('[RealtimeVoice] output audio analysis unavailable:', error)
      this.dispose()
    }
  }

  start(audioElement: HTMLAudioElement | null): void {
    if (audioElement) {
      void audioElement.play().catch(() => this.recoverPlayback(audioElement))
    } else {
      this.callbacks.emitPlaybackRecovery({
        ...this.callbacks.currentScope(),
        elapsedMs: 0,
        ok: false,
        recovered: false,
        recoveryLatencyMs: 0,
        playbackUnderruns: 1,
      })
    }
    this.resume()
    if (this.lipSyncActive) return
    this.lipSyncActive = true
    this.levelReported = 0
    this.levelReportedAt = performance.now()
    this.sampledAt = this.levelReportedAt - ANALYSIS_INTERVAL_MS
    this.callbacks.emitLipSyncLevel({ level: 0, active: true })
    this.scheduleAnalysis()
  }

  stop(): void {
    if (this.analysisFrame !== null) {
      window.cancelAnimationFrame(this.analysisFrame)
      this.analysisFrame = null
    }
    if (!this.lipSyncActive) return
    this.lipSyncActive = false
    this.levelReported = 0
    this.sampledAt = 0
    this.callbacks.emitLipSyncLevel({ level: 0, active: false })
    this.callbacks.emitPlaybackEnd()
  }

  dispose(): void {
    this.stop()
    this.audioSource?.disconnect()
    this.audioSource = null
    this.analyser = null
    this.samples = null
    if (this.audioContext) {
      void this.audioContext.close().catch(() => undefined)
      this.audioContext = null
    }
  }

  private async recoverPlayback(audioElement: HTMLAudioElement): Promise<void> {
    if (this.playbackRecoveryInFlight) return
    this.playbackRecoveryInFlight = true
    const startedAt = performance.now()
    const epoch = this.callbacks.currentOperationEpoch()
    try {
      audioElement.pause()
      await audioElement.play()
      if (epoch !== this.callbacks.currentOperationEpoch()) return
      const recoveryLatencyMs = Math.max(0, performance.now() - startedAt)
      this.callbacks.emitPlaybackRecovery({
        ...this.callbacks.currentScope(),
        elapsedMs: recoveryLatencyMs,
        ok: true,
        recovered: true,
        recoveryLatencyMs,
        playbackUnderruns: 1,
      })
    } catch {
      if (epoch !== this.callbacks.currentOperationEpoch()) return
      const recoveryLatencyMs = Math.max(0, performance.now() - startedAt)
      this.callbacks.emitPlaybackRecovery({
        ...this.callbacks.currentScope(),
        elapsedMs: recoveryLatencyMs,
        ok: false,
        recovered: false,
        recoveryLatencyMs,
        playbackUnderruns: 1,
      })
    } finally {
      this.playbackRecoveryInFlight = false
    }
  }

  private scheduleAnalysis(): void {
    if (!this.lipSyncActive || this.analysisFrame !== null) return
    this.analysisFrame = window.requestAnimationFrame(() => {
      this.analysisFrame = null
      this.sampleLevel()
      this.scheduleAnalysis()
    })
  }

  private sampleLevel(): void {
    if (!this.lipSyncActive) return
    const now = performance.now()
    if (now - this.sampledAt < ANALYSIS_INTERVAL_MS) return
    this.sampledAt = now
    const analyser = this.analyser
    const samples = this.samples
    let level = 0
    if (analyser && samples) {
      analyser.getFloatTimeDomainData(samples)
      let sumSquares = 0
      for (const sample of samples) sumSquares += sample * sample
      level = Math.max(0, Math.min(1, Math.sqrt(sumSquares / samples.length)))
    }

    const elapsed = now - this.levelReportedAt
    if (
      elapsed >= ANALYSIS_INTERVAL_MS
      && (Math.abs(level - this.levelReported) >= 0.003 || elapsed >= ANALYSIS_KEEPALIVE_MS)
    ) {
      this.levelReported = level
      this.levelReportedAt = now
      this.callbacks.emitLipSyncLevel({ level, active: true })
    }
  }
}
