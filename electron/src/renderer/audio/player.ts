import { type Ref, ref } from 'vue'
import type { GenerationEnvelope } from '../../shared/agent'
import type { PetSentenceEmotionCue, PetVisemeCue } from '../../shared/pet-control'
import { AudioPlayerEventBridge } from './playbackEventBridge'
import type { PcmLipSyncEnvelope } from './pcm-audio-utils'
import { normalizePlaybackUrl, preparePcmPlayback, type QueuedAudio } from './playback-source'
import { PlaybackQueue } from './playback-queue'
import { PlaybackTimeline } from './playback-timeline'
import { PlaybackLipSync } from './playback-lip-sync'
import { bindPlaybackMute } from './playback-mute'
export { buildPcmS16leEnvelope, pcmS16leToWavBlob } from './pcm-audio-utils'
export type { PcmLipSyncEnvelope } from './pcm-audio-utils'

export interface TtsPlaybackDetail extends GenerationEnvelope {
  audio_url?: string
  sessionId?: string
  text?: string
  sentenceEmotionCues?: PetSentenceEmotionCue[]
  petLinkEnabled?: boolean
  isFinal?: boolean
  durationMs?: number
  visemeCues?: PetVisemeCue[]
}

export interface PcmPlaybackDetail extends Omit<TtsPlaybackDetail, 'audio_url'> {
  audio: Uint8Array
  audioFormat: 'pcm_s16le'
  sampleRate: number
  channels: number
  sampleWidthBytes: 2
}

interface AudioStartedDetail extends TtsPlaybackDetail {
  audio_url: string
  segmentId: number
  utteranceId: string
  durationMs?: number
}

export interface TtsStopDetail {
  interrupted?: boolean
  petLipSyncHandled?: boolean
}

export class AudioPlayer {
  private audioElement: HTMLAudioElement | null = null
  private isPlaying: Ref<boolean> = ref(false)
  private playbackToken = 0
  private playbackQueueEpoch = 0
  private playbackPending = false
  private readonly queue = new PlaybackQueue(() => {
    if (!this.isPlaying.value && !this.playbackPending && this.queue.length > 0) {
      void this.playNextQueued()
    }
  })
  private currentOwnedObjectUrl: string | null = null
  private readonly lipSync: PlaybackLipSync
  private readonly timeline = new PlaybackTimeline()
  private ttsStreamOpen = false
  private ttsStreamFinalReceived = false
  private activeGenerationId: string | null = null
  private readonly closedTtsGenerations = new Set<string>()
  private segmentEndedHandler: (() => void) | null = null
  private segmentErrorHandler: (() => void) | null = null
  private segmentProgressHandler: (() => void) | null = null
  private segmentMetadataHandler: (() => void) | null = null

  constructor(bindOutput?: typeof bindPlaybackMute) {
    this.audioElement = new Audio()
    this.lipSync = new PlaybackLipSync(this.audioElement)
    bindOutput?.(this.audioElement)
  }

  async play(audioUrl: string, detail: Omit<TtsPlaybackDetail, 'audio_url'> = { version: 1 }): Promise<void> {
    if (detail.generationId && this.closedTtsGenerations.has(detail.generationId)) return
    if (this.isPlaying.value || this.playbackPending || this.ttsStreamOpen) this.stop()
    this.queue.clear()
    this.releaseCurrentObjectUrl()
    this.activeGenerationId = detail.generationId || null
    const token = this.nextPlaybackToken()
    const started = await this.startPlayback(audioUrl, detail, token)
    if (!started && token === this.playbackToken) this.finishPlayback(true)
  }

  enqueue(audioUrl: string, detail: Omit<TtsPlaybackDetail, 'audio_url'> = { version: 1 }): void {
    this.enqueueInternal({ audioUrl, detail })
  }

  enqueuePcm(detail: PcmPlaybackDetail): void {
    const item = preparePcmPlayback(detail)
    // Genie reuses sequence for every PCM chunk in one utterance. Socket.IO
    // already preserves chunk order, so sequence de-duplication would drop audio.
    if (item) this.enqueueInternal(item, false)
  }

  private enqueueInternal(item: QueuedAudio, orderBySequence = true): void {
    const { audioUrl } = item
    if (!audioUrl.trim()) return
    const generationId = item.detail.generationId
    if (generationId && this.closedTtsGenerations.has(generationId)) {
      if (item.ownedObjectUrl) URL.revokeObjectURL(item.ownedObjectUrl)
      return
    }
    if (generationId) this.openTtsStream(generationId)
    if (!this.queue.enqueue(item, orderBySequence)) return
    if (!this.isPlaying.value && !this.playbackPending && this.queue.length > 0) {
      void this.playNextQueued()
    }
  }

  private async startPlayback(
    audioUrl: string,
    detail: Omit<TtsPlaybackDetail, 'audio_url'>,
    token: number,
    ownedObjectUrl?: string,
    lipSyncEnvelope?: PcmLipSyncEnvelope,
  ): Promise<boolean> {
    if (!this.audioElement) {
      if (ownedObjectUrl) URL.revokeObjectURL(ownedObjectUrl)
      return false
    }
    try {
      const playbackUrl = await normalizePlaybackUrl(audioUrl)
      if (!playbackUrl || token !== this.playbackToken) {
        if (ownedObjectUrl) URL.revokeObjectURL(ownedObjectUrl)
        return false
      }

      this.detachSegmentListeners()
      const { segmentId, utteranceId } = this.timeline.start(detail.generationId, detail.durationMs)
      const endedHandler = () => {
        if (this.segmentEndedHandler !== endedHandler || token !== this.playbackToken) return
        this.finishCurrentSegment()
      }
      const errorHandler = () => {
        if (this.segmentErrorHandler !== errorHandler || token !== this.playbackToken) return
        this.finishCurrentSegment()
      }
      const progressHandler = () => {
        if (this.segmentProgressHandler !== progressHandler || token !== this.playbackToken) return
        this.emitAudioProgress()
      }
      const metadataHandler = () => {
        if (this.segmentMetadataHandler !== metadataHandler || token !== this.playbackToken) return
        this.emitAudioProgress()
      }
      this.segmentEndedHandler = endedHandler
      this.segmentErrorHandler = errorHandler
      this.segmentProgressHandler = progressHandler
      this.segmentMetadataHandler = metadataHandler
      this.audioElement.addEventListener('ended', endedHandler)
      this.audioElement.addEventListener('error', errorHandler)
      this.audioElement.addEventListener('timeupdate', progressHandler)
      this.audioElement.addEventListener('loadedmetadata', metadataHandler)
      this.currentOwnedObjectUrl = ownedObjectUrl ?? null
      this.audioElement.src = playbackUrl
      this.audioElement.load?.()
      this.isPlaying.value = true
      const petLinkEnabled = detail.petLinkEnabled !== false
      const lipSyncStart = this.lipSync.start(
        petLinkEnabled, playbackUrl, lipSyncEnvelope, detail.visemeCues, () => token === this.playbackToken,
      )
      if (lipSyncStart && !(await lipSyncStart)) return false
      if (token !== this.playbackToken) return false

      // The analyzer request is primed before the media element starts. Do not
      // await HTMLAudioElement.play(): Chromium can leave that promise pending
      // while the media clock is already advancing, especially for short WAVs.
      // The started event describes our playback start boundary, while ended or
      // error events remain responsible for the lifecycle's terminal boundary.
      const playPromise = Promise.resolve(this.audioElement.play())
      void playPromise.catch((error) => {
        if (token !== this.playbackToken || !this.isPlaying.value) return
        console.debug('[AudioPlayer] media playback failed:', error)
        this.finishCurrentSegment()
      })
      const startedDetail: AudioStartedDetail = { audio_url: playbackUrl, version: detail.version, segmentId, utteranceId }
      if (detail.text) {
        startedDetail.text = detail.text
      }
      if (petLinkEnabled && detail.sentenceEmotionCues?.length) {
        startedDetail.sentenceEmotionCues = detail.sentenceEmotionCues
      }
      if (detail.durationMs && detail.durationMs > 0) {
        startedDetail.durationMs = Math.round(detail.durationMs)
      } else if (Number.isFinite(this.audioElement.duration) && this.audioElement.duration > 0) {
        startedDetail.durationMs = Math.round(this.audioElement.duration * 1000)
      }
      if (!petLinkEnabled) {
        startedDetail.petLinkEnabled = false
      }
      if (detail.sessionId) startedDetail.sessionId = detail.sessionId
      if (detail.generationId) startedDetail.generationId = detail.generationId
      if (detail.requestId) startedDetail.requestId = detail.requestId
      if (detail.turnId) startedDetail.turnId = detail.turnId
      if (detail.interruptionEpoch !== undefined) startedDetail.interruptionEpoch = detail.interruptionEpoch
      if (detail.conversationId) startedDetail.conversationId = detail.conversationId
      if (detail.operationId) startedDetail.operationId = detail.operationId
      if (detail.stepIndex !== undefined) startedDetail.stepIndex = detail.stepIndex
      if (detail.sequence !== undefined) startedDetail.sequence = detail.sequence
      if (detail.isFinal !== undefined) startedDetail.isFinal = detail.isFinal
      window.dispatchEvent(new CustomEvent('pet:audio-started', { detail: startedDetail }))
      this.emitAudioProgress()
      return true
    } catch (err) {
      if (ownedObjectUrl && this.currentOwnedObjectUrl !== ownedObjectUrl) URL.revokeObjectURL(ownedObjectUrl)
      if (token !== this.playbackToken) return false
      console.error('Failed to play audio:', err)
      this.detachSegmentListeners()
      this.isPlaying.value = false
      this.timeline.clearSegment()
      this.releaseCurrentObjectUrl()
      return false
    }
  }

  stop(options: TtsStopDetail = {}): void {
    this.playbackQueueEpoch += 1
    this.queue.clear()
    this.playbackPending = false
    this.ttsStreamOpen = false
    this.ttsStreamFinalReceived = false
    this.closeTtsGeneration()
    this.activeGenerationId = null
    this.nextPlaybackToken()
    if (this.audioElement) {
      this.audioElement.pause()
      this.audioElement.currentTime = 0
    }
    this.finishPlayback(true, options, true)
  }

  getIsPlaying(): Ref<boolean> {
    return this.isPlaying
  }

  private nextPlaybackToken(): number {
    this.playbackToken += 1
    return this.playbackToken
  }

  private async playNextQueued(): Promise<void> {
    if (this.playbackPending || this.isPlaying.value) return
    this.playbackPending = true
    const queueEpoch = this.playbackQueueEpoch
    try {
      while (queueEpoch === this.playbackQueueEpoch && !this.isPlaying.value && this.queue.length > 0) {
        const next = this.queue.shift()
        if (!next) break
        const token = this.nextPlaybackToken()
        await this.startPlayback(next.audioUrl, next.detail, token, next.ownedObjectUrl, next.lipSyncEnvelope)
      }
      if (queueEpoch === this.playbackQueueEpoch && !this.isPlaying.value && this.queue.length === 0) {
        if (!this.ttsStreamOpen) window.dispatchEvent(new CustomEvent('pet:audio-ended', { detail: { generationId: this.activeGenerationId || undefined } }))
      }
    } finally {
      if (queueEpoch === this.playbackQueueEpoch) {
        this.playbackPending = false
        this.drainTtsStreamIfComplete()
      }
    }
  }

  private finishCurrentSegment(): void {
    this.detachSegmentListeners()
    this.timeline.complete(this.audioElement)
    const hasNext = this.queue.length > 0
    if (hasNext) {
      // Keep the mouth active across queued PCM segments; the next segment
      // immediately replaces the envelope on the same audio clock.
      this.detachSegmentListeners()
      this.isPlaying.value = false
      this.releaseCurrentObjectUrl()
      void this.playNextQueued()
      return
    }
    if (this.ttsStreamOpen) {
      this.isPlaying.value = false
      this.drainTtsStreamIfComplete()
    } else {
      this.closeTtsGeneration()
      this.finishPlayback(true)
    }
  }

  private finishPlayback(force = false, options: TtsStopDetail = {}, emitEnded = true): void {
    if (!this.isPlaying.value && !force) return
    this.detachSegmentListeners()
    this.isPlaying.value = false
    this.lipSync.stop(options)
    this.timeline.reset()
    this.releaseCurrentObjectUrl()
    if (emitEnded) {
      window.dispatchEvent(new CustomEvent('pet:audio-ended', { detail: { generationId: this.activeGenerationId || undefined } }))
    }
  }

  private closeTtsGeneration(): void {
    if (!this.activeGenerationId) return
    this.closedTtsGenerations.add(this.activeGenerationId)
    if (this.closedTtsGenerations.size > 64) {
      const oldest = this.closedTtsGenerations.values().next().value
      if (oldest) this.closedTtsGenerations.delete(oldest)
    }
  }

  markTtsStreamComplete(generationId?: string): void {
    if (generationId && this.closedTtsGenerations.has(generationId)) return
    if (generationId && this.activeGenerationId && generationId !== this.activeGenerationId
      && !this.closedTtsGenerations.has(this.activeGenerationId)) return
    if (generationId) this.activeGenerationId = generationId
    this.ttsStreamOpen = true
    this.ttsStreamFinalReceived = true
    this.drainTtsStreamIfComplete()
  }

  private openTtsStream(generationId?: string): void {
    if (!generationId) return
    if (generationId !== this.activeGenerationId) {
      this.activeGenerationId = generationId
      this.ttsStreamFinalReceived = false
      this.timeline.resetDurations()
    }
    this.ttsStreamOpen = true
  }

  private drainTtsStreamIfComplete(): void {
    if (!this.ttsStreamOpen || !this.ttsStreamFinalReceived || this.isPlaying.value || this.playbackPending || this.queue.length > 0) return
    if (this.queue.hasBuffered) return
    this.ttsStreamOpen = false
    this.closeTtsGeneration()
    this.finishPlayback(true, {}, true)
  }
  private detachSegmentListeners(): void {
    if (!this.audioElement) return
    if (this.segmentEndedHandler) {
      this.audioElement.removeEventListener('ended', this.segmentEndedHandler)
      this.segmentEndedHandler = null
    }
    if (this.segmentErrorHandler) {
      this.audioElement.removeEventListener('error', this.segmentErrorHandler)
      this.segmentErrorHandler = null
    }
    if (this.segmentProgressHandler) {
      this.audioElement.removeEventListener('timeupdate', this.segmentProgressHandler)
      this.segmentProgressHandler = null
    }
    if (this.segmentMetadataHandler) {
      this.audioElement.removeEventListener('loadedmetadata', this.segmentMetadataHandler)
      this.segmentMetadataHandler = null
    }
  }

  private emitAudioProgress(): void {
    const detail = this.timeline.progress(this.audioElement)
    if (detail) window.dispatchEvent(new CustomEvent('pet:audio-progress', { detail }))
  }

  private releaseCurrentObjectUrl(): void {
    if (!this.currentOwnedObjectUrl) return
    URL.revokeObjectURL(this.currentOwnedObjectUrl)
    this.currentOwnedObjectUrl = null
  }
}

// 全局播放器实例
let globalPlayer: AudioPlayer | null = null

export function getAudioPlayer(): AudioPlayer {
  if (!globalPlayer) {
    globalPlayer = new AudioPlayer(bindPlaybackMute)
  }
  return globalPlayer
}

let globalEventBridge: AudioPlayerEventBridge | null = null
const GLOBAL_AUDIO_BRIDGE_KEY = '__yuizakiAudioPlaybackBridge'

export function getAudioPlayerEventBridge(): AudioPlayerEventBridge {
  if (!globalEventBridge) {
    globalEventBridge = new AudioPlayerEventBridge({
      play: (audioUrl, detail) => getAudioPlayer().play(audioUrl, detail),
      stop: (options) => getAudioPlayer().stop(options),
      enqueue: (audioUrl, detail) => getAudioPlayer().enqueue(audioUrl, detail),
      enqueuePcm: (detail) => getAudioPlayer().enqueuePcm(detail),
      markTtsStreamComplete: (generationId) => getAudioPlayer().markTtsStreamComplete(generationId),
    })
  }
  return globalEventBridge
}

const attachGlobalAudioBridge = (): void => {
  if (typeof window === 'undefined') return

  const host = window as Window & {
    [GLOBAL_AUDIO_BRIDGE_KEY]?: AudioPlayerEventBridge
  }
  const bridge = getAudioPlayerEventBridge()

  // Module reloads can reuse the same window. Detach the previous bridge so
  // playback events are delivered to exactly one AudioPlayer instance.
  host[GLOBAL_AUDIO_BRIDGE_KEY]?.detach(window)
  bridge.attach(window)
  host[GLOBAL_AUDIO_BRIDGE_KEY] = bridge
}

// 监听 TTS 播放事件（兼容老的 WS 事件 + 新的 Socket.IO 事件）
if (typeof window !== 'undefined') {
  // 旧的 WS 路径：由 wsClient 触发 pet:tts-play / pet:tts-stop
  attachGlobalAudioBridge()


  // 新的 Socket.IO 路径：直接监听 tts:done 事件由 chatStore 中注册

}
