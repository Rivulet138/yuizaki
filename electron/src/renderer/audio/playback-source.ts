import { resolveBackendUrl } from '../api/clients/http-client'
import { buildPcmS16leEnvelope, pcmS16leToWavBlob, type PcmLipSyncEnvelope } from './pcm-audio-utils'
import type { PcmPlaybackDetail, TtsPlaybackDetail } from './player'

export type QueuedAudio = {
  audioUrl: string
  detail: Omit<TtsPlaybackDetail, 'audio_url'>
  ownedObjectUrl?: string
  lipSyncEnvelope?: PcmLipSyncEnvelope
}

export const normalizePlaybackUrl = async (audioUrl: string): Promise<string> => {
  const trimmed = audioUrl.trim()
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^blob:/i.test(trimmed)) return trimmed
  if (/^data:audio\//i.test(trimmed)) return trimmed
  if (/^file:\/\//i.test(trimmed)) return ''
  return resolveBackendUrl(trimmed)
}

export function preparePcmPlayback(detail: PcmPlaybackDetail): QueuedAudio | undefined {
  if (detail.audioFormat !== 'pcm_s16le' || detail.sampleWidthBytes !== 2 || detail.audio.byteLength === 0) return undefined
  const wavBlob = pcmS16leToWavBlob(detail.audio, detail.sampleRate, detail.channels)
  const lipSyncEnvelope = buildPcmS16leEnvelope(detail.audio, detail.sampleRate, detail.channels)
  const objectUrl = URL.createObjectURL(wavBlob)
  const durationMs = Math.round(detail.audio.byteLength / (detail.sampleRate * detail.channels * 2) * 1000)
  const { audio: _audio, audioFormat: _format, sampleRate: _rate, channels: _channels, sampleWidthBytes: _width, ...playbackDetail } = detail
  return {
    audioUrl: objectUrl,
    detail: { ...playbackDetail, durationMs },
    ownedObjectUrl: objectUrl,
    lipSyncEnvelope,
  }
}
