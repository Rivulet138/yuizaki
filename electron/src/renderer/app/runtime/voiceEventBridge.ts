export interface VoiceEventHost {
  addEventListener: (type: string, listener: EventListener) => void
  removeEventListener: (type: string, listener: EventListener) => void
}

export interface VoiceShortcutHost {
  on: (event: string, handler: (...args: any[]) => void) => void
  off: (event: string, handler: (...args: any[]) => void) => void
}

export interface VoiceEventBridgeHandlers {
  onLlmControl: EventListener
  onAudioStarted: EventListener
  onAudioEnded: EventListener
  onTtsStop: EventListener
  onRealtimeInterrupt: EventListener
  onRealtimeReconnect: () => void | Promise<void>
  onStartMic: () => void | Promise<void>
  onStopMic: () => void
  onToggleMic: () => void | Promise<void>
}

export class VoiceEventBridge {
  private eventHost: VoiceEventHost | null = null
  private shortcutHost: VoiceShortcutHost | null = null
  private micHeld = false
  private micStartPending = false
  private pendingStartReleased = false

  private readonly startMic = () => {
    if (this.micHeld) return
    this.micHeld = true
    if (this.micStartPending) return
    this.micStartPending = true
    this.pendingStartReleased = false
    void Promise.resolve().then(() => this.handlers.onStartMic()).finally(() => {
      this.micStartPending = false
      if (this.pendingStartReleased) {
        this.handlers.onStopMic()
        if (this.micHeld) {
          this.micHeld = false
          this.startMic()
        }
      }
    }).catch((error) => console.error('[VoiceEventBridge] microphone start failed:', error))
  }

  private readonly stopMic = () => {
    if (!this.micHeld) return
    this.micHeld = false
    if (this.micStartPending) this.pendingStartReleased = true
    this.handlers.onStopMic()
  }

  private readonly onBrowserInputAction: EventListener = (event) => {
    const action = (event as CustomEvent<{ action?: string }>).detail?.action
    if (action === 'startVoice') this.startMic()
    if (action === 'stopVoice') this.stopMic()
  }

  constructor(private readonly handlers: VoiceEventBridgeHandlers) {}

  attach(eventHost: VoiceEventHost, shortcutHost: VoiceShortcutHost): void {
    if (this.eventHost === eventHost && this.shortcutHost === shortcutHost) return
    this.detach()
    this.eventHost = eventHost
    this.shortcutHost = shortcutHost

    eventHost.addEventListener('pet:llm-control', this.handlers.onLlmControl)
    eventHost.addEventListener('pet:audio-started', this.handlers.onAudioStarted)
    eventHost.addEventListener('pet:audio-ended', this.handlers.onAudioEnded)
    eventHost.addEventListener('pet:tts-stop', this.handlers.onTtsStop)
    eventHost.addEventListener('pet:realtime-interrupt', this.handlers.onRealtimeInterrupt)
    eventHost.addEventListener('pet:realtime-reconnect', this.handlers.onRealtimeReconnect as EventListener)
    eventHost.addEventListener('yuizaki:input-action', this.onBrowserInputAction)

    shortcutHost.on('shortcut:start-mic', this.startMic)
    shortcutHost.on('shortcut:stop-mic', this.stopMic)
    shortcutHost.on('shortcut:toggle-mic', this.handlers.onToggleMic)
  }

  detach(): void {
    this.stopMic()
    if (this.eventHost) {
      this.eventHost.removeEventListener('pet:llm-control', this.handlers.onLlmControl)
      this.eventHost.removeEventListener('pet:audio-started', this.handlers.onAudioStarted)
      this.eventHost.removeEventListener('pet:audio-ended', this.handlers.onAudioEnded)
      this.eventHost.removeEventListener('pet:tts-stop', this.handlers.onTtsStop)
      this.eventHost.removeEventListener('pet:realtime-interrupt', this.handlers.onRealtimeInterrupt)
      this.eventHost.removeEventListener('pet:realtime-reconnect', this.handlers.onRealtimeReconnect as EventListener)
      this.eventHost.removeEventListener('yuizaki:input-action', this.onBrowserInputAction)
    }
    if (this.shortcutHost) {
      this.shortcutHost.off('shortcut:start-mic', this.startMic)
      this.shortcutHost.off('shortcut:stop-mic', this.stopMic)
      this.shortcutHost.off('shortcut:toggle-mic', this.handlers.onToggleMic)
    }
    this.eventHost = null
    this.shortcutHost = null
  }
}
