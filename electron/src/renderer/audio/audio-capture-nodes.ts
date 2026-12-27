import { t } from '@/i18n';
import pcmCaptureWorkletUrl from './pcm-capture.worklet.ts?worker&url';

type BrowserWindowWithAudioContext = Window & typeof globalThis & {
  webkitAudioContext?: typeof AudioContext;
};

export class AudioCaptureNodes {
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private worklet: AudioWorkletNode | null = null;
  private zeroGain: GainNode | null = null;
  private inputTrack: MediaStreamTrack | null = null;

  requestStream(sampleRate: number, deviceId?: string): Promise<MediaStream> {
    return navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        sampleRate,
        ...(deviceId?.trim() ? { deviceId: { ideal: deviceId.trim() } } : {}),
      },
    });
  }

  useStream(stream: MediaStream, onTrackEnded: () => void): MediaStreamTrack {
    this.mediaStream = stream;
    const track = stream.getAudioTracks()[0];
    if (!track) throw new Error(t('audio.micNotFound'));
    this.inputTrack = track;
    track.addEventListener('ended', onTrackEnded, { once: true });
    return track;
  }

  createContext(sampleRate: number, trackSampleRate?: number): number {
    const AudioContextConstructor = window.AudioContext || (window as BrowserWindowWithAudioContext).webkitAudioContext;
    if (!AudioContextConstructor) {
      throw new Error('AudioContext is not available in this browser');
    }
    this.audioContext = new AudioContextConstructor({
      sampleRate,
      latencyHint: 'interactive',
    });
    return this.audioContext.sampleRate || trackSampleRate || sampleRate;
  }

  prepareGraph(): Promise<void> | undefined {
    const context = this.audioContext!;
    const stream = this.mediaStream!;
    this.source = context.createMediaStreamSource(stream);
    this.zeroGain = context.createGain();
    this.zeroGain.gain.value = 0;

    if (context.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      return context.audioWorklet.addModule(pcmCaptureWorkletUrl);
    }
  }

  connectGraph(
    useWorklet: boolean,
    chunkSize: number,
    isRecording: () => boolean,
    onSamples: (samples: Float32Array) => void,
  ): void {
    const context = this.audioContext!;
    const source = this.source!;
    const zeroGain = this.zeroGain!;
    if (useWorklet) {
      this.worklet = new AudioWorkletNode(context, 'yuizaki-pcm-capture');
      this.worklet.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (!isRecording() || !(event.data instanceof ArrayBuffer)) return;
        onSamples(new Float32Array(event.data));
      };
      source.connect(this.worklet);
      this.worklet.connect(zeroGain);
    } else {
      this.processor = context.createScriptProcessor(chunkSize, 1, 1);
      this.processor.onaudioprocess = (event) => {
        if (!isRecording()) return;
        onSamples(event.inputBuffer.getChannelData(0));
      };
      source.connect(this.processor);
      this.processor.connect(zeroGain);
    }
    zeroGain.connect(context.destination);
  }

  disconnect(onTrackEnded: () => void): void {
    if (this.processor) {
      this.processor.disconnect();
      this.processor = null;
    }

    if (this.worklet) {
      this.worklet.port.onmessage = null;
      this.worklet.disconnect();
      this.worklet = null;
    }

    if (this.zeroGain) {
      this.zeroGain.disconnect();
      this.zeroGain = null;
    }

    if (this.source) {
      this.source.disconnect();
      this.source = null;
    }

    if (this.audioContext) {
      void this.audioContext.close();
      this.audioContext = null;
    }

    if (this.mediaStream) {
      if (this.inputTrack) {
        this.inputTrack.removeEventListener('ended', onTrackEnded);
        this.inputTrack = null;
      }
      this.mediaStream.getTracks().forEach((track) => {
        track.stop();
      });
      this.mediaStream = null;
    }
  }
}
