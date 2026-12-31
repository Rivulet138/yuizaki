import { describe, expect, it, vi } from 'vitest'
import { VoiceEventBridge, type VoiceEventBridgeHandlers } from './voiceEventBridge'

function setup() {
  const eventHost = new EventTarget()
  const shortcuts = new Map<string, (...args: any[]) => void>()
  const shortcutHost = {
    on: (event: string, handler: (...args: any[]) => void) => { shortcuts.set(event, handler) },
    off: (event: string, handler: (...args: any[]) => void) => {
      if (shortcuts.get(event) === handler) shortcuts.delete(event)
    },
  }
  const handlers: VoiceEventBridgeHandlers = {
    onLlmControl: vi.fn(), onAudioStarted: vi.fn(), onAudioEnded: vi.fn(),
    onTtsStop: vi.fn(), onRealtimeInterrupt: vi.fn(), onRealtimeReconnect: vi.fn(),
    onStartMic: vi.fn(), onStopMic: vi.fn(), onToggleMic: vi.fn(),
  }
  const bridge = new VoiceEventBridge(handlers)
  const dispatch = (action: string) => eventHost.dispatchEvent(new CustomEvent('yuizaki:input-action', { detail: { action } }))
  return { eventHost, shortcutHost, shortcuts, handlers, bridge, dispatch }
}

describe('VoiceEventBridge microphone input', () => {
  it('handles browser actions once and removes listeners on detach', async () => {
    const { eventHost, shortcutHost, handlers, bridge, dispatch } = setup()
    bridge.attach(eventHost, shortcutHost)
    bridge.attach(eventHost, shortcutHost)
    dispatch('startVoice')
    dispatch('startVoice')
    await Promise.resolve()
    expect(handlers.onStartMic).toHaveBeenCalledTimes(1)
    dispatch('stopVoice')
    expect(handlers.onStopMic).toHaveBeenCalledTimes(1)
    bridge.detach()
    dispatch('startVoice')
    expect(handlers.onStartMic).toHaveBeenCalledTimes(1)
  })

  it('stops again after a pending start settles following release or detach', async () => {
    const { eventHost, shortcutHost, handlers, bridge, dispatch } = setup()
    let resolveStart!: () => void
    vi.mocked(handlers.onStartMic).mockReturnValue(new Promise<void>(resolve => { resolveStart = resolve }))
    bridge.attach(eventHost, shortcutHost)
    dispatch('startVoice')
    await Promise.resolve()
    bridge.detach()
    expect(handlers.onStopMic).toHaveBeenCalledTimes(1)
    resolveStart()
    await vi.waitFor(() => expect(handlers.onStopMic).toHaveBeenCalledTimes(2))
  })

  it('restarts a renewed hold after the released start settles', async () => {
    const { eventHost, shortcutHost, shortcuts, handlers, bridge, dispatch } = setup()
    let resolveStart!: () => void
    vi.mocked(handlers.onStartMic).mockReturnValueOnce(new Promise<void>(resolve => { resolveStart = resolve }))
    bridge.attach(eventHost, shortcutHost)
    shortcuts.get('shortcut:start-mic')?.()
    await Promise.resolve()
    shortcuts.get('shortcut:stop-mic')?.()
    dispatch('startVoice')
    resolveStart()
    await vi.waitFor(() => expect(handlers.onStartMic).toHaveBeenCalledTimes(2))
    expect(handlers.onStopMic).toHaveBeenCalledTimes(2)
    dispatch('stopVoice')
    expect(handlers.onStopMic).toHaveBeenCalledTimes(3)
    bridge.detach()
  })
})
