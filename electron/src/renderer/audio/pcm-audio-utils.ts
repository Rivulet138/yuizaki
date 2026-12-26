const writeAscii = (view: DataView, offset: number, value: string) => {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index))
  }
}

export interface PcmLipSyncEnvelope {
  frameDurationMs: number
  levels: number[]
}

const PCM_LIP_SYNC_FRAME_MS = 33

export const buildPcmS16leEnvelope = (
  pcm: Uint8Array,
  sampleRate: number,
  channels: number,
  frameDurationMs = PCM_LIP_SYNC_FRAME_MS,
): PcmLipSyncEnvelope => {
  const safeRate = Math.max(8_000, Math.min(192_000, Math.round(sampleRate)))
  const safeChannels = Math.max(1, Math.min(2, Math.round(channels)))
  const safeFrameDurationMs = Math.max(16, Math.min(100, Math.round(frameDurationMs)))
  const sampleFrameCount = Math.floor(pcm.byteLength / (safeChannels * 2))
  const samplesPerEnvelopeFrame = Math.max(1, Math.round(safeRate * safeFrameDurationMs / 1_000))
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const levels: number[] = []

  for (let frameStart = 0; frameStart < sampleFrameCount; frameStart += samplesPerEnvelopeFrame) {
    const frameEnd = Math.min(sampleFrameCount, frameStart + samplesPerEnvelopeFrame)
    let sumSquares = 0
    let sampleCount = 0
    for (let sampleFrame = frameStart; sampleFrame < frameEnd; sampleFrame += 1) {
      for (let channel = 0; channel < safeChannels; channel += 1) {
        const byteOffset = (sampleFrame * safeChannels + channel) * 2
        const normalized = view.getInt16(byteOffset, true) / 32_768
        sumSquares += normalized * normalized
        sampleCount += 1
      }
    }
    levels.push(sampleCount > 0 ? Math.min(1, Math.sqrt(sumSquares / sampleCount)) : 0)
  }

  return {
    frameDurationMs: safeFrameDurationMs,
    levels,
  }
}

export const pcmS16leToWavBlob = (pcm: Uint8Array, sampleRate: number, channels: number): Blob => {
  const safeRate = Math.max(8_000, Math.min(192_000, Math.round(sampleRate)))
  const safeChannels = Math.max(1, Math.min(2, Math.round(channels)))
  const header = new ArrayBuffer(44)
  const view = new DataView(header)
  const byteRate = safeRate * safeChannels * 2
  const blockAlign = safeChannels * 2

  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + pcm.byteLength, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, safeChannels, true)
  view.setUint32(24, safeRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, pcm.byteLength, true)

  const pcmCopy = new Uint8Array(pcm.byteLength)
  pcmCopy.set(pcm)
  return new Blob([header, pcmCopy.buffer], { type: 'audio/wav' })
}
