import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openRealtimeVoiceConnection } from './realtime-voice-connection'
import { RealtimeVoiceSession } from './realtime-voice'

vi.mock('./realtime-voice-connection', () => ({
  openRealtimeVoiceConnection: vi.fn(),
}))

const options = { workspaceId: 'workspace', sessionId: 'voice', audioInputDeviceId: ' microphone ' }
const openConnection = vi.mocked(openRealtimeVoiceConnection)

function mockConnection() {
  const channel = { readyState: 'open', close: vi.fn() }
  const peer = { connectionState: 'connected', ontrack: vi.fn(), onconnectionstatechange: vi.fn(), close: vi.fn() }
  const track = { stop: vi.fn() }
  const stream = { getTracks: () => [track] }
  const audio = { srcObject: stream, pause: vi.fn(), remove: vi.fn() }
  openConnection.mockImplementation(async (options, lifecycle) => {
    lifecycle.disposeConnection()
    lifecycle.setStatus('connecting')
    await Promise.resolve()
    lifecycle.setConnectionIdentity({
      ...options,
      audioInputDeviceId: options.audioInputDeviceId?.trim() ?? '',
      model: 'voice-model',
      agentModel: '',
    })
    lifecycle.setConnectionResources({
      dataChannel: channel as unknown as RTCDataChannel,
      peer: peer as unknown as RTCPeerConnection,
      mediaStream: stream as unknown as MediaStream,
      audioElement: audio as unknown as HTMLAudioElement,
    })
    lifecycle.setConnectedAt(Date.now())
    lifecycle.setStatus('ready')
  })
  return { channel, peer, track, audio }
}

describe('RealtimeVoiceSession connection lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    openConnection.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shares an in-flight connection and reuses the matching session until it expires', async () => {
    mockConnection()
    const session = new RealtimeVoiceSession()
    await Promise.all([session.connect(options), session.connect(options)])
    await session.connect({ ...options, audioInputDeviceId: 'microphone' })
    expect(openConnection).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(55 * 60 * 1_000)
    expect(session.isConnected()).toBe(false)
    await session.connect(options)
    expect(openConnection).toHaveBeenCalledTimes(2)
    session.close()
  })

  it('cancels the disconnect timer on recovery and releases resources after a sustained disconnect', async () => {
    const { channel, peer, track, audio } = mockConnection()
    const session = new RealtimeVoiceSession()
    const events: string[] = []
    session.on('status', ({ status }) => events.push(status))
    session.on('error', ({ fatal, message }) => events.push(`${fatal}:${message}`))
    await session.connect(options)
    const lifecycle = openConnection.mock.calls[0]![1]
    const rtcPeer = peer as unknown as RTCPeerConnection

    peer.connectionState = 'disconnected'
    lifecycle.handleDisconnected(rtcPeer)
    vi.advanceTimersByTime(4_999)
    expect(session.getStatus()).toBe('ready')
    peer.connectionState = 'connected'
    lifecycle.clearDisconnectTimer()
    vi.advanceTimersByTime(1)
    expect(channel.close).not.toHaveBeenCalled()

    peer.connectionState = 'disconnected'
    lifecycle.handleDisconnected(rtcPeer)
    vi.advanceTimersByTime(5_000)
    expect(events).toEqual(['connecting', 'ready', 'true:Realtime voice connection was lost', 'error'])
    expect(channel.close).toHaveBeenCalledOnce()
    expect(peer.close).toHaveBeenCalledOnce()
    expect(peer.onconnectionstatechange).toBeNull()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(audio.pause).toHaveBeenCalledOnce()
    expect(audio.srcObject).toBeNull()
    expect(audio.remove).toHaveBeenCalledOnce()
  })
})
