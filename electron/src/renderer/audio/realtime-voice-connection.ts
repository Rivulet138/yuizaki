import { API_ORIGIN, requestJson } from '@/api/clients/http-client'
import type { RealtimeOutputAudioController } from './realtime-output-audio'
import type {
  ClientSecretResponse,
  RealtimeVoiceStatus,
} from './realtime-voice-contract'
import { readString, responseErrorMessage, waitForIceGathering } from './realtime-voice-transport'

const REALTIME_CALLS_URL = 'https://api.openai.com/v1/realtime/calls'

type VoiceMode = 'push-to-talk' | 'continuous'
type VadEagerness = 'low' | 'medium' | 'high' | 'auto'

type ConnectionResources = {
  peer: RTCPeerConnection
  dataChannel: RTCDataChannel
  mediaStream: MediaStream
  audioElement: HTMLAudioElement
}

export type RealtimeVoiceConnectionIdentity = {
  audioInputDeviceId: string
  workspaceId: string
  sessionId: string
  model: string
  agentModel: string
}

export interface RealtimeVoiceConnectionOptions {
  workspaceId: string
  sessionId: string
  audioInputDeviceId?: string
}

export interface RealtimeVoiceConnectionDependencies {
  voiceMode: VoiceMode
  vadEagerness: VadEagerness
  disposeConnection: () => void
  setStatus: (status: RealtimeVoiceStatus) => void
  setConnectionIdentity: (identity: RealtimeVoiceConnectionIdentity) => void
  outputAudio: Pick<RealtimeOutputAudioController, 'attach'>
  clearDisconnectTimer: () => void
  handleDisconnected: (peer: RTCPeerConnection) => void
  failConnection: (peer: RTCPeerConnection) => void
  handleServerEvent: (raw: unknown) => void
  setConnectionResources: (resources: ConnectionResources) => void
  setConnectedAt: (connectedAt: number) => void
  setPressStartedAt: (startedAt: number) => void
  emitConnect: (payload: { elapsedMs: number }) => void
}

export async function openRealtimeVoiceConnection(
  options: RealtimeVoiceConnectionOptions,
  dependencies: RealtimeVoiceConnectionDependencies,
): Promise<void> {
  const connectStartedAt = performance.now()
  dependencies.disposeConnection()
  dependencies.setStatus('connecting')
  const audioInputDeviceId = options.audioInputDeviceId?.trim() || ''
  dependencies.setConnectionIdentity({
    audioInputDeviceId,
    workspaceId: options.workspaceId,
    sessionId: options.sessionId,
    model: '',
    agentModel: '',
  })

  const secret = await requestJson<ClientSecretResponse>(`${API_ORIGIN}/api/realtime/client-secret`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      workspace_id: options.workspaceId,
      session_id: options.sessionId,
      voice_mode: dependencies.voiceMode,
      vad_eagerness: dependencies.vadEagerness,
    }),
  })
  if (!secret.client_secret.startsWith('ek_')) {
    throw new Error('Backend returned an invalid Realtime client secret')
  }
  dependencies.setConnectionIdentity({
    audioInputDeviceId,
    workspaceId: options.workspaceId,
    sessionId: options.sessionId,
    model: secret.model,
    agentModel: readString(secret.agent_model).trim(),
  })

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      ...(audioInputDeviceId ? { deviceId: { ideal: audioInputDeviceId } } : {}),
    },
  })
  const track = stream.getAudioTracks()[0]
  if (!track) {
    stream.getTracks().forEach((item) => item.stop())
    throw new Error('No microphone audio track is available')
  }
  track.enabled = false

  const peer = new RTCPeerConnection()
  const audioElement = document.createElement('audio')
  audioElement.autoplay = true
  audioElement.setAttribute('aria-hidden', 'true')
  audioElement.style.display = 'none'
  document.body.appendChild(audioElement)
  peer.ontrack = (event) => {
    const remoteStream = event.streams[0] ?? new MediaStream([event.track])
    audioElement.srcObject = remoteStream
    dependencies.outputAudio.attach(remoteStream)
    void audioElement.play().catch(() => undefined)
  }
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') {
      dependencies.clearDisconnectTimer()
      return
    }
    if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
      dependencies.failConnection(peer)
      return
    }
    if (peer.connectionState === 'disconnected') {
      dependencies.handleDisconnected(peer)
    }
  }
  peer.addTrack(track, stream)

  const dataChannel = peer.createDataChannel('oai-events')
  const channelReady = new Promise<void>((resolve, reject) => {
    const timeoutId = window.setTimeout(
      () => reject(new Error('Realtime data channel timed out')),
      10_000,
    )
    dataChannel.addEventListener('open', () => {
      clearTimeout(timeoutId)
      resolve()
    }, { once: true })
    dataChannel.addEventListener('error', () => {
      clearTimeout(timeoutId)
      reject(new Error('Realtime data channel failed'))
    }, { once: true })
  })
  dataChannel.addEventListener('message', (event) => dependencies.handleServerEvent(event.data))

  dependencies.setConnectionResources({ peer, dataChannel, mediaStream: stream, audioElement })

  const offer = await peer.createOffer()
  await peer.setLocalDescription(offer)
  await waitForIceGathering(peer)
  const sdp = peer.localDescription?.sdp
  if (!sdp) throw new Error('Realtime WebRTC offer did not contain SDP')

  const answer = await fetch(REALTIME_CALLS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret.client_secret}`,
      'Content-Type': 'application/sdp',
    },
    body: sdp,
  })
  if (!answer.ok) throw new Error(await responseErrorMessage(answer))
  await peer.setRemoteDescription({ type: 'answer', sdp: await answer.text() })
  await channelReady
  dependencies.setConnectedAt(Date.now())
  dependencies.setStatus('ready')
  if (dependencies.voiceMode === 'continuous') {
    track.enabled = true
    dependencies.setPressStartedAt(performance.now())
    dependencies.setStatus('recording')
  }
  dependencies.emitConnect({ elapsedMs: Math.max(0, performance.now() - connectStartedAt) })
}