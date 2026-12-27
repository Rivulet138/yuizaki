import type { QueuedAudio } from './playback-source'

const SEQUENCE_GAP_TIMEOUT_MS = 250

export class PlaybackQueue {
  private queue: QueuedAudio[] = []
  private readonly sequenceBuffers = new Map<string, Map<number, QueuedAudio>>()
  private readonly nextSequenceByGeneration = new Map<string, number>()
  private readonly sequenceGapTimers = new Map<string, number>()

  constructor(private readonly onGapReleased: () => void) {}

  get length(): number {
    return this.queue.length
  }

  get hasBuffered(): boolean {
    return [...this.sequenceBuffers.values()].some((buffer) => buffer.size > 0)
  }

  shift(): QueuedAudio | undefined {
    return this.queue.shift()
  }

  enqueue(item: QueuedAudio, orderBySequence: boolean): boolean {
    const { generationId, sequence } = item.detail
    if (orderBySequence && generationId && sequence !== undefined && Number.isInteger(sequence) && sequence >= 0) {
      const nextSequence = this.nextSequenceByGeneration.get(generationId) ?? 0
      if (sequence < nextSequence) {
        if (item.ownedObjectUrl) URL.revokeObjectURL(item.ownedObjectUrl)
        return false
      }
      const buffer = this.sequenceBuffers.get(generationId) ?? new Map<number, QueuedAudio>()
      const previous = buffer.get(sequence)
      if (previous?.ownedObjectUrl) URL.revokeObjectURL(previous.ownedObjectUrl)
      buffer.set(sequence, item)
      this.sequenceBuffers.set(generationId, buffer)
      this.flushSequenceBuffer(generationId, item.detail.isFinal === true)
      return true
    }
    this.queue.push(item)
    return true
  }

  private flushSequenceBuffer(generationId: string, isFinal: boolean): void {
    const buffer = this.sequenceBuffers.get(generationId)
    if (!buffer) return
    let next = this.nextSequenceByGeneration.get(generationId) ?? 0
    while (buffer.has(next)) {
      const item = buffer.get(next)
      if (!item) break
      buffer.delete(next)
      this.queue.push(item)
      next += 1
    }
    // Hold a final segment briefly for an earlier segment that is still in flight.
    // If it never arrives, release the remaining segments so playback cannot deadlock.
    if (isFinal && buffer.size > 0 && !this.sequenceGapTimers.has(generationId)) {
      const timer = window.setTimeout(() => {
        this.sequenceGapTimers.delete(generationId)
        const pending = this.sequenceBuffers.get(generationId)
        if (!pending) return
        for (const sequence of [...pending.keys()].sort((left, right) => left - right)) {
          const item = pending.get(sequence)
          if (item) this.queue.push(item)
        }
        pending.clear()
        this.sequenceBuffers.delete(generationId)
        this.nextSequenceByGeneration.delete(generationId)
        this.onGapReleased()
      }, SEQUENCE_GAP_TIMEOUT_MS)
      this.sequenceGapTimers.set(generationId, timer)
      return
    }
    this.nextSequenceByGeneration.set(generationId, next)
    if (buffer.size === 0) {
      this.sequenceBuffers.delete(generationId)
      const timer = this.sequenceGapTimers.get(generationId)
      if (timer !== undefined) {
        window.clearTimeout(timer)
        this.sequenceGapTimers.delete(generationId)
      }
    }
  }

  clear(): void {
    for (const item of this.queue) {
      if (item.ownedObjectUrl) URL.revokeObjectURL(item.ownedObjectUrl)
    }
    for (const buffer of this.sequenceBuffers.values()) {
      for (const item of buffer.values()) {
        if (item.ownedObjectUrl) URL.revokeObjectURL(item.ownedObjectUrl)
      }
    }
    this.queue = []
    this.sequenceBuffers.clear()
    this.nextSequenceByGeneration.clear()
    for (const timer of this.sequenceGapTimers.values()) window.clearTimeout(timer)
    this.sequenceGapTimers.clear()
  }
}
