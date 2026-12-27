export class PlaybackTimeline {
  private nextSegmentId = 0
  private activeSegmentId: number | null = null
  private activeUtteranceId: string | null = null
  private utteranceCompletedDurationMs = 0
  private utteranceKnownDurationMs = 0
  private activeSegmentDurationMs: number | undefined

  start(generationId?: string, durationMs?: number): { segmentId: number; utteranceId: string } {
    const segmentId = ++this.nextSegmentId
    const utteranceId = generationId || `segment:${segmentId}`
    if (utteranceId !== this.activeUtteranceId) {
      this.activeUtteranceId = utteranceId
      this.resetDurations()
    }
    this.activeSegmentId = segmentId
    this.activeSegmentDurationMs = durationMs && durationMs > 0
      ? Math.round(durationMs)
      : undefined
    if (this.activeSegmentDurationMs !== undefined) {
      this.utteranceKnownDurationMs += this.activeSegmentDurationMs
    }
    return { segmentId, utteranceId }
  }

  complete(audioElement: HTMLAudioElement | null): void {
    const actualDurationMs = audioElement && Number.isFinite(audioElement.duration) && audioElement.duration > 0
      ? Math.round(audioElement.duration * 1000)
      : undefined
    if (actualDurationMs !== undefined) {
      const estimatedDurationMs = this.activeSegmentDurationMs ?? 0
      this.utteranceKnownDurationMs += actualDurationMs - estimatedDurationMs
      this.activeSegmentDurationMs = actualDurationMs
    }
    this.utteranceCompletedDurationMs += this.activeSegmentDurationMs ?? 0
  }

  resetDurations(): void {
    this.utteranceCompletedDurationMs = 0
    this.utteranceKnownDurationMs = 0
  }

  clearSegment(): void {
    this.activeSegmentId = null
    this.activeSegmentDurationMs = undefined
  }

  reset(): void {
    this.clearSegment()
    this.activeUtteranceId = null
    this.resetDurations()
  }

  progress(audioElement: HTMLAudioElement | null) {
    if (!audioElement || this.activeSegmentId === null) return
    const mediaDurationMs = Number.isFinite(audioElement.duration) && audioElement.duration > 0
      ? Math.round(audioElement.duration * 1000)
      : undefined
    const currentSegmentDurationMs = mediaDurationMs ?? this.activeSegmentDurationMs ?? 0
    const durationMs = this.utteranceKnownDurationMs > 0
      ? this.utteranceKnownDurationMs
      : currentSegmentDurationMs || undefined
    const currentTimeMs = this.utteranceCompletedDurationMs + Math.min(
      Math.max(0, Math.round(audioElement.currentTime * 1000)),
      currentSegmentDurationMs || Number.MAX_SAFE_INTEGER,
    )
    return {
      segmentId: this.activeSegmentId,
      utteranceId: this.activeUtteranceId,
      currentTimeMs,
      ...(durationMs !== undefined ? { durationMs } : {}),
    }
  }
}
