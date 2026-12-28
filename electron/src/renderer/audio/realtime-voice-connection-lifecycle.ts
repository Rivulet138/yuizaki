import type { RealtimeOutputAudioController } from './realtime-output-audio'
import { bindPlaybackMute } from './playback-mute'
import {
  openRealtimeVoiceConnection,
  type RealtimeVoiceConnectionDependencies,
  type RealtimeVoiceConnectionOptions,
} from './realtime-voice-connection'

const DISCONNECT_GRACE_MS = 5_000
const MAX_REUSABLE_SESSION_MS = 55 * 60 * 1_000

type ConnectionHost = Pick<
  RealtimeVoiceConnectionDependencies,
  'setStatus' | 'setConnectionIdentity' | 'handleServerEvent' | 'setPressStartedAt' | 'emitConnect'
> & {
  disposeConnection: () => void
  emitError: (message: string) => void
  outputAudio: Pick<RealtimeOutputAudioController, 'attach' | 'dispose'>
}

export class RealtimeVoiceConnectionLifecycle {
  private peer: RTCPeerConnection | null = null
  private dataChannel: RTCDataChannel | null = null
  private mediaStream: MediaStream | null = null
  private audioElement: HTMLAudioElement | null = null
  private unbindPlaybackMute: (() => void) | null = null
  private connectedAt = 0
  private disconnectTimer: number | null = null
  private connectionPromise: Promise<void> | null = null

  constructor(private readonly host: ConnectionHost) {}

  get inFlight(): Promise<void> | null {
    return this.connectionPromise
  }

  get audio(): HTMLAudioElement | null {
    return this.audioElement
  }

  get microphone(): MediaStream | null {
    return this.mediaStream
  }

  isConnected(): boolean {
    return this.dataChannel?.readyState === 'open'
      && this.peer?.connectionState !== 'failed'
      && this.peer?.connectionState !== 'closed'
      && Date.now() - this.connectedAt < MAX_REUSABLE_SESSION_MS
  }

  connect(
    options: RealtimeVoiceConnectionOptions,
    voiceMode: RealtimeVoiceConnectionDependencies['voiceMode'],
    vadEagerness: RealtimeVoiceConnectionDependencies['vadEagerness'],
  ): Promise<void> {
    this.connectionPromise = this.openConnection(options, voiceMode, vadEagerness)
      .catch((error) => {
        this.host.setStatus('error')
        this.host.emitError(error instanceof Error ? error.message : 'Realtime voice connection failed')
        this.host.disposeConnection()
        throw error
      })
      .finally(() => {
        this.connectionPromise = null
      })
    return this.connectionPromise
  }

  private async openConnection(
    options: RealtimeVoiceConnectionOptions,
    voiceMode: RealtimeVoiceConnectionDependencies['voiceMode'],
    vadEagerness: RealtimeVoiceConnectionDependencies['vadEagerness'],
  ): Promise<void> {
    await openRealtimeVoiceConnection(options, {
      ...this.host,
      voiceMode,
      vadEagerness,
      clearDisconnectTimer: () => this.clearDisconnectTimer(),
      handleDisconnected: (peer) => this.handlePeerDisconnected(peer),
      failConnection: (peer) => this.failConnection(peer),
      setConnectionResources: ({ peer, dataChannel, mediaStream, audioElement }) => {
        this.peer = peer
        this.dataChannel = dataChannel
        this.mediaStream = mediaStream
        this.audioElement = audioElement
        this.unbindPlaybackMute?.()
        this.unbindPlaybackMute = bindPlaybackMute(audioElement)
      },
      setConnectedAt: (connectedAt) => { this.connectedAt = connectedAt },
    })
  }

  private handlePeerDisconnected(peer: RTCPeerConnection): void {
    if (this.disconnectTimer !== null) return
    this.disconnectTimer = window.setTimeout(() => {
      this.disconnectTimer = null
      if (peer.connectionState === 'disconnected') this.failConnection(peer)
    }, DISCONNECT_GRACE_MS)
  }

  sendEvent(payload: Record<string, unknown>): void {
    if (this.dataChannel?.readyState !== 'open') {
      throw new Error('Realtime data channel is not ready')
    }
    this.dataChannel.send(JSON.stringify(payload))
  }

  clearDisconnectTimer(): void {
    if (this.disconnectTimer === null) return
    window.clearTimeout(this.disconnectTimer)
    this.disconnectTimer = null
  }

  private failConnection(peer: RTCPeerConnection): void {
    if (this.peer !== peer) return
    this.clearDisconnectTimer()
    this.host.emitError('Realtime voice connection was lost')
    this.host.disposeConnection()
    this.host.setStatus('error')
  }

  dispose(): void {
    this.unbindPlaybackMute?.()
    this.unbindPlaybackMute = null
    if (this.dataChannel) {
      this.dataChannel.close()
      this.dataChannel = null
    }
    if (this.peer) {
      this.peer.ontrack = null
      this.peer.onconnectionstatechange = null
      this.peer.close()
      this.peer = null
    }
    this.mediaStream?.getTracks().forEach((track) => track.stop())
    this.mediaStream = null
    this.host.outputAudio.dispose()
    if (this.audioElement) {
      this.audioElement.pause()
      this.audioElement.srcObject = null
      this.audioElement.remove()
      this.audioElement = null
    }
    this.connectedAt = 0
  }
}
