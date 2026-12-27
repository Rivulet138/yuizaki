import type { BrowserWindow, WebContents } from 'electron'
import type { AvatarCapabilitySnapshot, AvatarCommand, AvatarCommandResult } from '../shared/avatar-command'
import { AVATAR_COMMAND_DELIVERY_TTL_MS } from '../shared/avatar-command'

const LIPSYNC_READY_TIMEOUT_MS = 750
const PET_STATE_REQUEST_TIMEOUT_MS = 400
const PENDING_RENDERER_MESSAGE_TTL_MS = 1500
const PENDING_RENDERER_MESSAGE_LIMIT = 32
const QUEUED_RENDERER_CHANNELS = new Set([
  'pet:trigger-expression',
  'pet:trigger-expression-mix',
  'pet:trigger-animation',
  'pet:trigger-emotion',
  'pet:behavior-state',
  'pet:lipsync-start',
  'pet:lipsync-stop',
  'pet:lipsync-level',
  'pet:lipsync-viseme',
  'pet:avatar-command',
])

/** Owns renderer readiness, queued delivery and request acknowledgement lifetimes. */
export class PetWindowRendererRequests {
  private rendererReady = false
  private avatarCapabilities: AvatarCapabilitySnapshot | null = null
  private readonly pendingAvatarCommands = new Map<string, {
    resolve: (result: AvatarCommandResult) => void
    sequence: number
    timer: NodeJS.Timeout
  }>()
  private readonly pendingLipSyncStarts = new Map<string, {
    resolve: () => void
    timer: NodeJS.Timeout
  }>()
  private readonly pendingPetStateRequests = new Map<number, {
    resolve: (success: boolean) => void
    timer: NodeJS.Timeout
  }>()
  private pendingRendererMessages: Array<{ channel: string; data?: unknown; expiresAt: number }> = []
  private petStateRequestSequence = 0

  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  private get win(): BrowserWindow | null {
    return this.getWindow()
  }

  get isReady(): boolean {
    return this.rendererReady
  }

  resetReady(): void {
    this.rendererReady = false
  }

  handleRendererReady(sender: WebContents, replay: () => void): boolean {
    if (
      !this.win ||
      this.win.isDestroyed() ||
      sender !== this.win.webContents ||
      sender.isDestroyed()
    ) {
      return false
    }

    if (this.rendererReady) {
      return true
    }

    this.rendererReady = true
    replay()
    this.flushPendingRendererMessages()
    return true
  }

  handleAvatarCapabilities(sender: WebContents, payload: unknown): boolean {
    if (!this.isCurrentRenderer(sender)) return false
    if (payload === null) {
      this.avatarCapabilities = null
      return true
    }
    if (typeof payload !== 'object') return false
    this.avatarCapabilities = payload as AvatarCapabilitySnapshot
    return true
  }

  handleAvatarCommandResult(sender: WebContents, payload: unknown): boolean {
    if (!this.isCurrentRenderer(sender) || !payload || typeof payload !== 'object') return false
    const result = payload as AvatarCommandResult
    if (typeof result.commandId !== 'string') return false
    const pending = this.pendingAvatarCommands.get(result.commandId)
    if (!pending || result.sequence !== pending.sequence) return false
    clearTimeout(pending.timer)
    this.pendingAvatarCommands.delete(result.commandId)
    pending.resolve(result)
    return true
  }

  getAvatarCapabilities(): AvatarCapabilitySnapshot | null {
    return this.avatarCapabilities
  }

  requestAvatarCapabilities(): void {
    this.sendToRenderer('pet:request-avatar-capabilities')
  }

  startLipSync(audioUrl: string): Promise<void> {
    if (!this.rendererReady || !this.win || this.win.isDestroyed() || this.win.webContents.isDestroyed()) {
      return Promise.resolve()
    }

    const requestId = `lipsync_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingLipSyncStarts.delete(requestId)
        resolve()
      }, LIPSYNC_READY_TIMEOUT_MS)
      this.pendingLipSyncStarts.set(requestId, { resolve, timer })
      this.sendToRenderer('pet:lipsync-start', { audioUrl, requestId })
    })
  }

  handleLipSyncReady(sender: WebContents, payload: unknown): boolean {
    if (!this.isCurrentRenderer(sender) || !payload || typeof payload !== 'object') return false
    const requestId = (payload as { requestId?: unknown }).requestId
    if (typeof requestId !== 'string') return false
    const pending = this.pendingLipSyncStarts.get(requestId)
    if (!pending) return false
    clearTimeout(pending.timer)
    this.pendingLipSyncStarts.delete(requestId)
    pending.resolve()
    return true
  }

  sendAvatarCommand(command: AvatarCommand): Promise<AvatarCommandResult> {
    if (!this.rendererReady || !this.win || this.win.isDestroyed() || this.win.webContents.isDestroyed()) {
      return Promise.resolve({
        commandId: command.id,
        sequence: command.sequence,
        status: 'rejected',
        message: 'Pet renderer is not ready',
        at: Date.now(),
      })
    }
    if (this.pendingAvatarCommands.has(command.id)) {
      return Promise.resolve({
        commandId: command.id,
        sequence: command.sequence,
        status: 'rejected',
        message: 'Avatar command id is already pending',
        at: Date.now(),
      })
    }

    return new Promise((resolve) => {
      const deliveryCommand: AvatarCommand = {
        ...command,
        expiresAt: Math.min(
          command.expiresAt ?? Number.POSITIVE_INFINITY,
          Date.now() + AVATAR_COMMAND_DELIVERY_TTL_MS,
        ),
      }
      const timer = setTimeout(() => {
        this.pendingAvatarCommands.delete(command.id)
        resolve({
          commandId: command.id,
          sequence: command.sequence,
          status: 'timeout',
          message: 'Pet renderer acknowledgement timed out; command delivery is unknown',
          at: Date.now(),
        })
      }, 1200)
      this.pendingAvatarCommands.set(command.id, { resolve, sequence: command.sequence, timer })
      this.sendToRenderer('pet:avatar-command', deliveryCommand)
    })
  }

  private isCurrentRenderer(sender: WebContents): boolean {
    return Boolean(
      this.win
      && !this.win.isDestroyed()
      && sender === this.win.webContents
      && !sender.isDestroyed(),
    )
  }

  invalidateAvatarRenderer(message: string): void {
    this.rendererReady = false
    this.avatarCapabilities = null
    for (const [requestId, pending] of this.pendingPetStateRequests) {
      clearTimeout(pending.timer)
      this.pendingPetStateRequests.delete(requestId)
      pending.resolve(false)
    }
    for (const [requestId, pending] of this.pendingLipSyncStarts) {
      clearTimeout(pending.timer)
      this.pendingLipSyncStarts.delete(requestId)
      pending.resolve()
    }
    const at = Date.now()
    for (const [commandId, pending] of this.pendingAvatarCommands) {
      clearTimeout(pending.timer)
      this.pendingAvatarCommands.delete(commandId)
      pending.resolve({
        commandId,
        sequence: pending.sequence,
        status: 'dropped',
        message,
        at,
      })
    }
  }

  requestPetState(): void {
    this.sendToRenderer('pet:request-state')
  }

  requestPetStateAndWait(timeoutMs = PET_STATE_REQUEST_TIMEOUT_MS): Promise<boolean> {
    if (!this.rendererReady || !this.win || this.win.isDestroyed() || this.win.webContents.isDestroyed()) {
      return Promise.resolve(false)
    }
    const requestId = ++this.petStateRequestSequence
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPetStateRequests.delete(requestId)
        resolve(false)
      }, timeoutMs)
      this.pendingPetStateRequests.set(requestId, { resolve: (success) => resolve(success), timer })
      this.sendToRenderer('pet:request-state')
    })
  }

  notifyPetStateUpdated(): void {
    for (const [requestId, pending] of this.pendingPetStateRequests) {
      clearTimeout(pending.timer)
      this.pendingPetStateRequests.delete(requestId)
      pending.resolve(true)
    }
  }

  sendToRenderer(channel: string, data?: unknown): void {
    if (this.win && !this.win.isDestroyed() && this.rendererReady) {
      this.win.webContents.send(channel, data)
      return
    }
    if (!QUEUED_RENDERER_CHANNELS.has(channel)) {
      return
    }
    const now = Date.now()
    this.pendingRendererMessages = this.pendingRendererMessages.filter((message) => message.expiresAt > now)
    if (this.pendingRendererMessages.length >= PENDING_RENDERER_MESSAGE_LIMIT) {
      this.pendingRendererMessages.shift()
    }
    this.pendingRendererMessages.push({
      channel,
      data,
      expiresAt: now + PENDING_RENDERER_MESSAGE_TTL_MS,
    })
  }

  private flushPendingRendererMessages(): void {
    if (!this.win || this.win.isDestroyed() || !this.rendererReady) return
    const now = Date.now()
    const pending = this.pendingRendererMessages
    this.pendingRendererMessages = []
    for (const message of pending) {
      if (message.expiresAt > now) {
        this.win.webContents.send(message.channel, message.data)
      }
    }
  }

}
