import type { PetVisemeCue } from '../../shared/pet-control'
import { petControl } from '../utils/petControl'
import type { PcmLipSyncEnvelope } from './pcm-audio-utils'
import type { TtsStopDetail } from './player'

const URL_LIP_SYNC_START_TIMEOUT_MS = 500

type ActiveLipSyncMode = 'none' | 'url' | 'pcm-level'

export class PlaybackLipSync {
  private currentPetLinkEnabled = true
  private activeLipSyncMode: ActiveLipSyncMode = 'none'
  private pcmLipSyncFrame: number | null = null
  private pcmLipSyncEnvelope: PcmLipSyncEnvelope | null = null
  private lastPcmLipSyncFrame = -1
  private pcmVisemeCues: PetVisemeCue[] = []
  private lastPcmVisemeKey: string | null = null
  private lipSyncAbortController: AbortController | null = null

  constructor(private readonly audioElement: HTMLAudioElement | null) {}

  start(
    enabled: boolean,
    playbackUrl: string,
    envelope: PcmLipSyncEnvelope | undefined,
    visemeCues: PetVisemeCue[] | undefined,
    isCurrent: () => boolean,
  ): Promise<boolean> | undefined {
    this.currentPetLinkEnabled = enabled
    if (!enabled) return
    if (envelope?.levels.length) {
      this.activeLipSyncMode = 'pcm-level'
      this.startPcmLipSync(envelope, visemeCues)
      return
    }
    this.activeLipSyncMode = 'url'
    const controller = new AbortController()
    this.lipSyncAbortController = controller
    const lipSyncStart = petControl.startLipSync(playbackUrl, {
      source: 'automation',
      signal: controller.signal,
    })
    return this.waitForUrlLipSync(lipSyncStart, controller, isCurrent)
  }

  private async waitForUrlLipSync(
    lipSyncStart: ReturnType<typeof petControl.startLipSync>,
    controller: AbortController,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    const timeoutMarker = Symbol('lip-sync-start-timeout')
    let timeoutId: number | null = null
    let timedOut = false
    try {
      const result = await Promise.race([
        lipSyncStart.then(() => undefined),
        new Promise<typeof timeoutMarker>((resolve) => {
          timeoutId = setTimeout(() => resolve(timeoutMarker), URL_LIP_SYNC_START_TIMEOUT_MS)
        }),
      ])
      if (result === timeoutMarker) {
        timedOut = true
        console.debug('[AudioPlayer] pet lip sync start timed out; continuing audio playback')
        void lipSyncStart
          .catch((error) => {
            if (controller.signal.aborted || !isCurrent()) return
            console.debug('[AudioPlayer] failed to start pet lip sync:', error)
          })
          .finally(() => {
            if (this.lipSyncAbortController === controller) {
              this.lipSyncAbortController = null
            }
          })
      }
    } catch (error) {
      if (!isCurrent() || controller.signal.aborted) {
        return false
      }
      console.debug('[AudioPlayer] failed to start pet lip sync:', error)
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId)
      }
      if (this.lipSyncAbortController === controller && !timedOut) {
        this.lipSyncAbortController = null
      }
    }
    return isCurrent()
  }

  stop(options: TtsStopDetail): void {
    this.lipSyncAbortController?.abort()
    this.lipSyncAbortController = null
    if (this.activeLipSyncMode === 'pcm-level') {
      this.stopPcmLipSync()
    } else if (
      this.activeLipSyncMode === 'url'
      && this.currentPetLinkEnabled
      && options.petLipSyncHandled !== true
    ) {
      const stopLipSync = options.interrupted === true
        ? petControl.stopLipSync({ interrupted: true })
        : petControl.stopLipSync()
      void stopLipSync.catch((error) => {
        console.debug('[AudioPlayer] failed to stop pet lip sync:', error)
      })
    }
    this.activeLipSyncMode = 'none'
    this.currentPetLinkEnabled = true
  }

  private startPcmLipSync(envelope: PcmLipSyncEnvelope, visemeCues: PetVisemeCue[] = []): void {
    this.stopPcmLipSync(false)
    this.pcmLipSyncEnvelope = envelope
    this.pcmVisemeCues = [...visemeCues].sort((left, right) => left.offsetMs - right.offsetMs)
    this.lastPcmLipSyncFrame = -1
    this.lastPcmVisemeKey = null
    this.reportPcmLipSyncFrame()
    const tick = () => {
      if (!this.pcmLipSyncEnvelope) return
      this.reportPcmLipSyncFrame()
      this.pcmLipSyncFrame = window.requestAnimationFrame(tick)
    }
    this.pcmLipSyncFrame = window.requestAnimationFrame(tick)
  }

  private reportPcmLipSyncFrame(): void {
    if (!this.audioElement || !this.pcmLipSyncEnvelope) return
    const frameIndex = Math.min(
      this.pcmLipSyncEnvelope.levels.length - 1,
      Math.max(0, Math.floor(this.audioElement.currentTime * 1_000 / this.pcmLipSyncEnvelope.frameDurationMs)),
    )
    if (frameIndex !== this.lastPcmLipSyncFrame) {
      this.lastPcmLipSyncFrame = frameIndex
      const level = this.pcmLipSyncEnvelope.levels[frameIndex] ?? 0
      window.petApi?.pet?.setTtsLipSync?.(level, true)
      // The browser stage has no preload bridge; drive it from the same
      // audioElement.currentTime clock used for the Electron pet window.
      window.dispatchEvent(new CustomEvent('pet:lipsync-level', {
        detail: { level, active: true, source: 'tts-pcm' },
      }))
    }
    this.reportPcmViseme(this.audioElement.currentTime * 1_000)
  }

  private stopPcmLipSync(reportInactive = true): void {
    if (this.pcmLipSyncFrame !== null) {
      window.cancelAnimationFrame(this.pcmLipSyncFrame)
      this.pcmLipSyncFrame = null
    }
    this.pcmLipSyncEnvelope = null
    this.lastPcmLipSyncFrame = -1
    const hadVisemeTimeline = this.pcmVisemeCues.length > 0
    this.pcmVisemeCues = []
    this.lastPcmVisemeKey = null
    if (reportInactive) {
      window.petApi?.pet?.setTtsLipSync?.(0, false)
      window.dispatchEvent(new CustomEvent('pet:lipsync-level', {
        detail: { level: 0, active: false, source: 'tts-pcm' },
      }))
      if (hadVisemeTimeline) {
        window.petApi?.pet?.setTtsViseme?.('sil', 0, false)
        window.dispatchEvent(new CustomEvent('pet:lipsync-viseme', {
          detail: { viseme: 'sil', weight: 0, active: false, source: 'tts-pcm' },
        }))
      }
    }
  }

  private reportPcmViseme(playbackMs: number): void {
    if (this.pcmVisemeCues.length === 0) return
    let cueIndex = -1
    for (let index = 0; index < this.pcmVisemeCues.length; index += 1) {
      if ((this.pcmVisemeCues[index]?.offsetMs ?? Number.POSITIVE_INFINITY) > playbackMs) break
      cueIndex = index
    }
    const cue = cueIndex >= 0 ? this.pcmVisemeCues[cueIndex] : undefined
    const expired = cue?.durationMs !== undefined && playbackMs >= cue.offsetMs + cue.durationMs
    const viseme = !cue || expired ? 'sil' : cue.viseme
    const weight = !cue || expired ? 0 : cue.weight ?? 1
    const key = `${cueIndex}:${expired ? 'expired' : viseme}:${weight}`
    if (key === this.lastPcmVisemeKey) return
    this.lastPcmVisemeKey = key
    window.petApi?.pet?.setTtsViseme?.(viseme, weight, true)
    window.dispatchEvent(new CustomEvent('pet:lipsync-viseme', {
      detail: { viseme, weight, active: true, source: 'tts-pcm' },
    }))
  }}
