export type AudioInputHealth = 'unknown' | 'silent' | 'active' | 'disconnected';

export const AUDIO_SILENCE_GRACE_MS = 1_800;
export const AUDIO_SPEECH_RMS_THRESHOLD = 0.015;

export const computeRms = (samples: Float32Array): number => {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i] ?? 0;
    sum += value * value;
  }
  return Math.sqrt(sum / samples.length);
};

export const hasSpeechEnergy = (samples: Float32Array, threshold = AUDIO_SPEECH_RMS_THRESHOLD): boolean =>
  computeRms(samples) >= threshold;

export const classifyAudioInputHealth = (
  rms: number,
  silenceMs: number,
  trackState: MediaStreamTrackState = 'live',
): AudioInputHealth => {
  if (trackState === 'ended') return 'disconnected';
  if (Number.isFinite(rms) && rms >= AUDIO_SPEECH_RMS_THRESHOLD) return 'active';
  if (Number.isFinite(silenceMs) && silenceMs >= AUDIO_SILENCE_GRACE_MS) return 'silent';
  return 'unknown';
};

export class StreamingPcmNormalizer {
  private readonly ratio: number;
  private readonly inputBuffer: number[] = [];
  private readonly outputBuffer: number[] = [];
  private position = 0;

  constructor(
    inputSampleRate: number,
    outputSampleRate: number,
    private readonly chunkSize: number,
  ) {
    if (inputSampleRate <= 0 || outputSampleRate <= 0 || chunkSize <= 0) {
      throw new Error('Audio sample rates and chunk size must be positive');
    }
    this.ratio = inputSampleRate / outputSampleRate;
  }

  push(samples: Float32Array): Float32Array[] {
    if (samples.length === 0) return [];
    if (this.ratio === 1) {
      this.outputBuffer.push(...samples);
      return this.drain(false);
    }

    this.inputBuffer.push(...samples);
    while (this.position + 1 < this.inputBuffer.length) {
      const lowerIndex = Math.floor(this.position);
      const upperIndex = lowerIndex + 1;
      const fraction = this.position - lowerIndex;
      const lower = this.inputBuffer[lowerIndex] ?? 0;
      const upper = this.inputBuffer[upperIndex] ?? lower;
      this.outputBuffer.push(lower + ((upper - lower) * fraction));
      this.position += this.ratio;
    }

    const consumed = Math.min(
      Math.floor(this.position),
      Math.max(0, this.inputBuffer.length - 1),
    );
    if (consumed > 0) {
      this.inputBuffer.splice(0, consumed);
      this.position -= consumed;
    }
    return this.drain(false);
  }

  flush(): Float32Array[] {
    if (this.ratio !== 1 && this.inputBuffer.length > 0) {
      const last = this.inputBuffer.at(-1) ?? 0;
      while (this.position < this.inputBuffer.length) {
        const lowerIndex = Math.min(Math.floor(this.position), this.inputBuffer.length - 1);
        const upperIndex = Math.min(lowerIndex + 1, this.inputBuffer.length - 1);
        const fraction = this.position - Math.floor(this.position);
        const lower = this.inputBuffer[lowerIndex] ?? last;
        const upper = this.inputBuffer[upperIndex] ?? last;
        this.outputBuffer.push(lower + ((upper - lower) * fraction));
        this.position += this.ratio;
      }
      this.inputBuffer.length = 0;
      this.position = 0;
    }
    return this.drain(true);
  }

  private drain(padFinalChunk: boolean): Float32Array[] {
    const chunks: Float32Array[] = [];
    while (this.outputBuffer.length >= this.chunkSize) {
      chunks.push(Float32Array.from(this.outputBuffer.splice(0, this.chunkSize)));
    }
    if (padFinalChunk && this.outputBuffer.length > 0) {
      const finalChunk = new Float32Array(this.chunkSize);
      finalChunk.set(this.outputBuffer.splice(0));
      chunks.push(finalChunk);
    }
    return chunks;
  }
}

export function float32ToInt16(float32Array: Float32Array): Int16Array {
  const int16Array = new Int16Array(float32Array.length);
  for (let i = 0; i < float32Array.length; i += 1) {
    const sample = float32Array[i] ?? 0;
    const s = Math.max(-1, Math.min(1, sample));
    int16Array[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return int16Array;
}

export function arrayBufferToBase64(buffer: Int16Array): string {
  let binary = '';
  const bytes = new Uint8Array(buffer.buffer);
  const len = bytes.byteLength;
  // Chunk conversion to avoid max call stack size exceeded
  const chunkSize = 8192;
  for (let i = 0; i < len; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return btoa(binary);
}
