import { reactive, ref, type Ref } from 'vue';
import type { SocketClient } from '../net/socketClient';
import { chatClient } from '@/api/client';
import { t } from '@/i18n';
import { AudioCaptureNodes } from './audio-capture-nodes';
import {
  AUDIO_SPEECH_RMS_THRESHOLD,
  arrayBufferToBase64,
  classifyAudioInputHealth,
  computeRms,
  float32ToInt16,
  hasSpeechEnergy,
  StreamingPcmNormalizer,
  type AudioInputHealth,
} from './audio-capture-pcm';

export {
  AUDIO_SILENCE_GRACE_MS,
  AUDIO_SPEECH_RMS_THRESHOLD,
  classifyAudioInputHealth,
  hasSpeechEnergy,
  StreamingPcmNormalizer,
  type AudioInputHealth,
} from './audio-capture-pcm';

export type AudioCapturePhase = 'idle' | 'requesting' | 'recording' | 'stopping' | 'error';
export type AudioCapturePermission = 'unknown' | 'prompt' | 'granted' | 'denied';

export interface AudioCaptureStatus {
  phase: AudioCapturePhase;
  permission: AudioCapturePermission;
  isRecording: boolean;
  elapsedMs: number;
  sampleRate: number;
  inputSampleRate: number | null;
  audioProcessing: {
    echoCancellation: boolean | null;
    noiseSuppression: boolean | null;
    autoGainControl: boolean | null;
  };
  level: number;
  peak: number;
  speechDetected: boolean;
  inputHealth: AudioInputHealth;
  silenceMs: number;
  chunksSent: number;
  bytesSent: number;
  error: string | null;
  startedAt: number | null;
}

export interface AudioDeviceInventory {
  inputCount: number;
  outputCount: number;
  inputLabels: string[];
  outputLabels: string[];
}

interface AudioCaptureStartOptions {
  maxDurationMs?: number;
  sessionId?: string;
  interruptionEpoch?: number;
  deviceId?: string;
}

const DEFAULT_MAX_RECORDING_MS = 120_000;
const SILENCE_PREROLL_CHUNKS = 6;
const createEnvelopeId = (prefix: string) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const normalizeMicrophoneError = (error: unknown): string => {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
      return t('audio.micPermissionDenied');
    }
    if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
      return t('audio.micNotFound');
    }
    if (error.name === 'NotReadableError') {
      return t('audio.micBusy');
    }
  }
  return error instanceof Error && error.message ? error.message : t('audio.startFailed');
};

const readBooleanSetting = (value: unknown): boolean | null =>
  typeof value === 'boolean' ? value : null;

export const normalizeAudioProcessingSettings = (settings?: MediaTrackSettings) => ({
  echoCancellation: readBooleanSetting(settings?.echoCancellation),
  noiseSuppression: readBooleanSetting(settings?.noiseSuppression),
  autoGainControl: readBooleanSetting(settings?.autoGainControl),
});

/** Enumerate available endpoints without opening a device or persisting labels. */
export const enumerateAudioDevices = async (): Promise<AudioDeviceInventory> => {
  const enumerate = navigator.mediaDevices?.enumerateDevices;
  if (typeof enumerate !== 'function') {
    return { inputCount: 0, outputCount: 0, inputLabels: [], outputLabels: [] };
  }
  const devices = await enumerate.call(navigator.mediaDevices);
  const inputs = devices.filter((device) => device.kind === 'audioinput');
  const outputs = devices.filter((device) => device.kind === 'audiooutput');
  return {
    inputCount: inputs.length,
    outputCount: outputs.length,
    inputLabels: inputs.map((device) => device.label.trim()).filter(Boolean).slice(0, 8),
    outputLabels: outputs.map((device) => device.label.trim()).filter(Boolean).slice(0, 8),
  };
};

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

/** Enumerate input IDs for an explicit user-selected microphone. */
export const enumerateAudioInputDevices = async (): Promise<AudioInputDevice[]> => {
  const enumerate = navigator.mediaDevices?.enumerateDevices;
  if (typeof enumerate !== 'function') return [];
  const devices = await enumerate.call(navigator.mediaDevices);
  return devices
    .filter((device) => device.kind === 'audioinput' && device.deviceId.trim())
    .map((device) => ({ deviceId: device.deviceId, label: device.label.trim() || t('audio.unnamedDevice') }))
    .slice(0, 16);
};

export class AudioCapture {
  private readonly nodes = new AudioCaptureNodes();
  private pcmNormalizer: StreamingPcmNormalizer | null = null;
  private isRecording: Ref<boolean> = ref(false);
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private maxDurationTimer: ReturnType<typeof setTimeout> | null = null;
  private sampleRate = 16000;
  private chunkSize = 512; // samples per chunk (32ms @ 16kHz)
  private envelope: { sessionId: string; generationId: string; turnId: string; requestId: string; interruptionEpoch: number; version: 1 } | null = null;
  private speechDetected = false;
  private silencePreroll: Float32Array[] = [];
  private readonly handleInputTrackEnded = (): void => {
    this.status.inputHealth = 'disconnected';
    this.status.error = t('audio.deviceDisconnected');
    if (!this.isRecording.value) return;
    this.stop({ sendFinal: false });
    this.status.phase = 'error';
    this.status.isRecording = false;
    this.status.inputHealth = 'disconnected';
    this.status.error = t('audio.deviceDisconnected');
  };
  private readonly status = reactive<AudioCaptureStatus>({
    phase: 'idle',
    permission: 'unknown',
    isRecording: false,
    elapsedMs: 0,
    sampleRate: 16000,
    inputSampleRate: null,
    audioProcessing: {
      echoCancellation: null,
      noiseSuppression: null,
      autoGainControl: null,
    },
    level: 0,
    peak: 0,
    speechDetected: false,
    inputHealth: 'unknown',
    silenceMs: 0,
    chunksSent: 0,
    bytesSent: 0,
    error: null,
    startedAt: null,
  });

  constructor() {}

  async queryMicrophonePermission(): Promise<AudioCapturePermission> {
    try {
      if (!navigator.permissions?.query) {
        this.status.permission = 'unknown';
        return this.status.permission;
      }
      const permission = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      this.status.permission = permission.state;
      return this.status.permission;
    } catch {
      this.status.permission = 'unknown';
      return this.status.permission;
    }
  }

  async start(options: AudioCaptureStartOptions = {}): Promise<void> {
    if (this.isRecording.value) return;

    try {
      const socketClient = chatClient.getSocketClient();
      if (!socketClient.isConnected()) {
        throw new Error(t('audio.socketNotConnected'));
      }

      this.resetStatusForStart();
      const generationId = createEnvelopeId('gen_voice');
      this.envelope = {
        sessionId: options.sessionId?.trim() || 'default',
        generationId,
        turnId: createEnvelopeId('turn_voice'),
        requestId: `voice_${generationId}`,
        interruptionEpoch: options.interruptionEpoch ?? 0,
        version: 1,
      };
      this.status.phase = 'requesting';
      await this.queryMicrophonePermission();

      const stream = await this.nodes.requestStream(this.sampleRate, options.deviceId);
      const track = this.nodes.useStream(stream, this.handleInputTrackEnded);
      const audioTrackSettings = track.getSettings();
      this.status.audioProcessing = normalizeAudioProcessingSettings(audioTrackSettings);

      const inputSampleRate = this.nodes.createContext(this.sampleRate, audioTrackSettings?.sampleRate);
      this.pcmNormalizer = new StreamingPcmNormalizer(inputSampleRate, this.sampleRate, this.chunkSize);

      const workletModule = this.nodes.prepareGraph();
      if (workletModule) await workletModule;
      this.nodes.connectGraph(
        workletModule !== undefined,
        this.chunkSize,
        () => this.isRecording.value,
        (samples) => this.processInputSamples(samples, socketClient),
      );

      this.isRecording.value = true;
      this.status.phase = 'recording';
      this.status.isRecording = true;
      this.status.permission = 'granted';
      this.status.sampleRate = this.sampleRate;
      this.status.inputSampleRate = inputSampleRate;
      this.status.startedAt = Date.now();
      this.startTimers(options.maxDurationMs ?? DEFAULT_MAX_RECORDING_MS);
      console.log('[AudioCapture] Microphone started');
    } catch (err) {
      console.error('[AudioCapture] Failed to start microphone:', err);
      this.stop({ sendFinal: false });
      this.status.phase = 'error';
      this.status.error = normalizeMicrophoneError(err);
      this.status.isRecording = false;
      throw err;
    }
  }

  stop(options: { sendFinal?: boolean } = {}): void {
    const shouldSendFinal = options.sendFinal !== false;
    const wasRecording = this.isRecording.value;
    this.isRecording.value = false;
    this.status.isRecording = false;
    this.status.phase = wasRecording ? 'stopping' : this.status.phase;
    this.clearTimers();

    const socketClient = chatClient.getSocketClient();
    if (wasRecording && shouldSendFinal && socketClient.isConnected()) {
      for (const chunk of this.pcmNormalizer?.flush() ?? []) {
        this.sendAudioChunk(chunk, socketClient);
      }
      socketClient.sendAudioChunk('', this.sampleRate, true, this.envelope ?? undefined);
    }
    this.pcmNormalizer = null;
    this.envelope = null;
    this.speechDetected = false;
    this.silencePreroll = [];

    this.nodes.disconnect(this.handleInputTrackEnded);

    if (wasRecording) {
      this.status.phase = 'idle';
      this.status.level = 0;
      console.log('[AudioCapture] Microphone stopped');
    }
  }

  private sendAudioChunk(pcmData: Float32Array, socketClient: SocketClient): void {
    this.updateLevel(pcmData);
    if (!this.speechDetected) {
      this.silencePreroll.push(pcmData.slice());
      if (this.silencePreroll.length > SILENCE_PREROLL_CHUNKS) this.silencePreroll.shift();
      if (!hasSpeechEnergy(pcmData)) return;
      this.speechDetected = true;
      this.status.speechDetected = true;
      for (const preroll of this.silencePreroll) this.sendAudioChunkNow(preroll, socketClient);
      this.silencePreroll = [];
      return;
    }
    this.sendAudioChunkNow(pcmData, socketClient);
  }

  private sendAudioChunkNow(pcmData: Float32Array, socketClient: SocketClient): void {
    if (!socketClient.isConnected()) {
      const wasRecording = this.isRecording.value;
      this.status.error = t('audio.channelDisconnected');
      if (wasRecording) {
        // Do not emit a final empty turn after transport loss. Releasing the
        // device immediately prevents a silent microphone from staying open.
        this.stop({ sendFinal: false });
        this.status.phase = 'error';
        this.status.error = t('audio.channelDisconnected');
      }
      return;
    }

    // Convert Float32 to Int16
    const int16Data = float32ToInt16(pcmData);
    const base64 = arrayBufferToBase64(int16Data);

    socketClient.sendAudioChunk(base64, this.sampleRate, false, this.envelope ?? undefined);
    this.status.chunksSent += 1;
    this.status.bytesSent += int16Data.byteLength;
  }

  private processInputSamples(inputData: Float32Array, socketClient: SocketClient): void {
    for (const chunk of this.pcmNormalizer?.push(inputData) ?? []) {
      this.sendAudioChunk(chunk, socketClient);
    }
  }

  private resetStatusForStart(): void {
    this.status.phase = 'idle';
    this.status.isRecording = false;
    this.status.elapsedMs = 0;
    this.status.level = 0;
    this.status.peak = 0;
    this.status.speechDetected = false;
    this.status.inputHealth = 'unknown';
    this.status.silenceMs = 0;
    this.status.chunksSent = 0;
    this.status.bytesSent = 0;
    this.status.inputSampleRate = null;
    this.status.audioProcessing = {
      echoCancellation: null,
      noiseSuppression: null,
      autoGainControl: null,
    };
    this.status.error = null;
    this.status.startedAt = null;
    this.speechDetected = false;
    this.silencePreroll = [];
  }

  private startTimers(maxDurationMs: number): void {
    this.clearTimers();
    this.elapsedTimer = setInterval(() => {
      if (!this.status.startedAt) return;
      this.status.elapsedMs = Date.now() - this.status.startedAt;
    }, 250);
    this.maxDurationTimer = setTimeout(() => {
      if (this.isRecording.value) {
        this.stop();
      }
    }, Math.max(1_000, maxDurationMs));
  }

  private clearTimers(): void {
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
    if (this.maxDurationTimer) {
      clearTimeout(this.maxDurationTimer);
      this.maxDurationTimer = null;
    }
  }

  private updateLevel(pcmData: Float32Array): void {
    const rms = computeRms(pcmData);
    const level = Math.min(1, rms * 8);
    this.status.level = this.status.level * 0.72 + level * 0.28;
    this.status.peak = Math.max(this.status.peak * 0.96, level);
    const now = Date.now();
    if (rms >= AUDIO_SPEECH_RMS_THRESHOLD) {
      this.status.silenceMs = 0;
      this.status.inputHealth = 'active';
    } else {
      const baseline = this.status.startedAt ?? now;
      this.status.silenceMs = Math.max(0, now - baseline);
      this.status.inputHealth = classifyAudioInputHealth(rms, this.status.silenceMs);
    }
  }

  getIsRecording(): Ref<boolean> {
    return this.isRecording;
  }

  getStatus(): AudioCaptureStatus {
    return this.status;
  }
}

export const audioCapture = new AudioCapture();
