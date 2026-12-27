import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserWindow, type WebContents } from 'electron'
import type { AvatarCommand } from '../shared/avatar-command'
import { Live2DWindow } from './live2d-window'

vi.mock('electron', () => ({ BrowserWindow: vi.fn(), screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }) }, nativeImage: {}, net: {}, protocol: {}, shell: {} }))
vi.mock('./app-icon', () => ({ resolveAppIcon: vi.fn() }))
vi.mock('./trusted-renderer-url', () => ({ configureTrustedNavigation: vi.fn(), resolveTrustedDevServerUrl: () => null }))
vi.mock('./live2d-renderer-logging', () => ({
  logRendererConsoleMessage: vi.fn(), normalizeRendererConsoleLevel: vi.fn(), writeRendererLog: vi.fn(),
}))

const command = (overrides: Partial<AvatarCommand> = {}): AvatarCommand => ({
  version: 1, id: 'command', streamId: 'chat', sequence: 3, issuedAt: Date.now(),
  priority: 50, interrupt: 'queue', actions: [], ...overrides,
})

const setup = (ready = true) => {
  const pet = new Live2DWindow()
  const sender = { isDestroyed: vi.fn(() => false), send: vi.fn(), reloadIgnoringCache: vi.fn() }
  const window = { isDestroyed: vi.fn(() => false), webContents: sender }
  // Install only the transport used by these public request APIs, without creating an OS window.
  ;(pet as unknown as { win: BrowserWindow }).win = window as unknown as BrowserWindow
  const webContents = sender as unknown as WebContents
  if (ready) pet.handleRendererReady(webContents)
  sender.send.mockClear()
  return { pet, sender, webContents, window }
}

describe('Live2DWindow renderer requests', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10000)
  })
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('validates ready senders and replays configuration before queued messages only once', () => {
    const { pet, sender, webContents } = setup(false)
    pet.applyPetConfig({ opacity: 0.6 })
    pet.sendToRenderer('pet:trigger-expression', 'happy')
    expect(pet.handleRendererReady({ isDestroyed: () => false } as WebContents)).toBe(false)
    expect(sender.send).not.toHaveBeenCalled()
    expect(pet.handleRendererReady(webContents)).toBe(true)
    expect(sender.send.mock.calls).toEqual([
      ['pet:apply-config', expect.objectContaining({ opacity: 0.6 })],
      ['pet:interact-toggle', false], ['pet:request-avatar-capabilities', undefined],
      ['pet:request-state', undefined], ['pet:trigger-expression', 'happy'],
    ])
    sender.send.mockClear()
    expect(pet.handleRendererReady(webContents)).toBe(true)
    expect(sender.send).not.toHaveBeenCalled()
  })

  it('bounds the queue to 32 entries and drops messages at their 1500ms TTL', () => {
    const { pet, sender, webContents } = setup(false)
    pet.sendToRenderer('pet:trigger-expression', 'expired')
    vi.advanceTimersByTime(1500)
    pet.sendToRenderer('pet:apply-config', {})
    for (let index = 0; index < 33; index++) pet.sendToRenderer('pet:trigger-emotion', index)
    pet.handleRendererReady(webContents)
    const queued = sender.send.mock.calls.filter(([channel]) => channel === 'pet:trigger-emotion')
    expect(queued.map(([, data]) => data)).toEqual(Array.from({ length: 32 }, (_, index) => index + 1))
    expect(sender.send.mock.calls.some(([, data]) => data === 'expired')).toBe(false)
    expect(sender.send.mock.calls.some(([channel]) => channel === 'pet:apply-config')).toBe(false)
  })

  it('discards queued messages that expire before ready without another enqueue', () => {
    const { pet, sender, webContents } = setup(false)
    pet.sendToRenderer('pet:trigger-expression', 'expired')
    vi.advanceTimersByTime(1500)
    pet.handleRendererReady(webContents)
    expect(sender.send.mock.calls.some(([channel]) => channel === 'pet:trigger-expression')).toBe(false)
  })

  it('honors a custom state timeout without settling a later waiter', async () => {
    const { pet } = setup()
    const early = pet.requestPetStateAndWait(50)
    const later = pet.requestPetStateAndWait()
    vi.advanceTimersByTime(50)
    await expect(early).resolves.toBe(false)
    expect(vi.getTimerCount()).toBe(1)
    pet.notifyPetStateUpdated()
    await expect(later).resolves.toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('correlates command results by sender, id and sequence and preserves delivery expiry', async () => {
    const { pet, sender, webContents } = setup()
    const pending = pet.sendAvatarCommand(command())
    expect(sender.send).toHaveBeenLastCalledWith('pet:avatar-command', expect.objectContaining({ expiresAt: 11000 }))
    await expect(pet.sendAvatarCommand(command())).resolves.toMatchObject({ status: 'rejected' })
    const result = { commandId: 'command', sequence: 3, status: 'completed', at: Date.now() }
    expect(pet.handleAvatarCommandResult({} as WebContents, result)).toBe(false)
    expect(pet.handleAvatarCommandResult(webContents, { ...result, sequence: 4 })).toBe(false)
    expect(pet.handleAvatarCommandResult(webContents, result)).toBe(true)
    await expect(pending).resolves.toEqual(result)
    expect(pet.handleAvatarCommandResult(webContents, result)).toBe(false)
    const earlier = pet.sendAvatarCommand(command({ expiresAt: 10500 }))
    expect(sender.send).toHaveBeenLastCalledWith('pet:avatar-command', expect.objectContaining({ expiresAt: 10500 }))
    pet.reloadRenderer()
    await expect(earlier).resolves.toMatchObject({ status: 'dropped' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('acknowledges lipsync by request id and resolves all current state waiters', async () => {
    const { pet, sender, webContents } = setup()
    const lipsync = pet.startLipSync('audio.wav')
    const requestId = sender.send.mock.calls[0]?.[1].requestId
    expect(pet.handleLipSyncReady(webContents, { requestId: 'unknown' })).toBe(false)
    expect(pet.handleLipSyncReady({} as WebContents, { requestId })).toBe(false)
    expect(pet.handleLipSyncReady(webContents, { requestId })).toBe(true)
    await expect(lipsync).resolves.toBeUndefined()
    const states = [pet.requestPetStateAndWait(), pet.requestPetStateAndWait(900)]
    pet.notifyPetStateUpdated()
    await expect(Promise.all(states)).resolves.toEqual([true, true])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves independent state, lipsync and command timeout boundaries and ignores late replies', async () => {
    const { pet, sender, webContents } = setup()
    const state = pet.requestPetStateAndWait()
    const lipsync = pet.startLipSync('audio.wav')
    const requestId = sender.send.mock.calls.find(([channel]) => channel === 'pet:lipsync-start')?.[1].requestId
    const avatar = pet.sendAvatarCommand(command())
    vi.advanceTimersByTime(400)
    await expect(state).resolves.toBe(false)
    expect(vi.getTimerCount()).toBe(2)
    vi.advanceTimersByTime(350)
    await expect(lipsync).resolves.toBeUndefined()
    expect(pet.handleLipSyncReady(webContents, { requestId })).toBe(false)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(450)
    await expect(avatar).resolves.toMatchObject({ status: 'timeout', sequence: 3 })
    expect(pet.handleAvatarCommandResult(webContents, { commandId: 'command', sequence: 3 })).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears capabilities and pending work on reload and retains unexpired recovery messages', async () => {
    const { pet, sender, webContents } = setup()
    const capabilities = { revision: 'model-1' }
    expect(pet.handleAvatarCapabilities({} as WebContents, capabilities)).toBe(false)
    expect(pet.handleAvatarCapabilities(webContents, capabilities)).toBe(true)
    expect(pet.getAvatarCapabilities()).toEqual(capabilities)
    const avatar = pet.sendAvatarCommand(command())
    const lipsync = pet.startLipSync('audio.wav')
    const state = pet.requestPetStateAndWait()
    pet.reloadRenderer()
    await expect(avatar).resolves.toMatchObject({ status: 'dropped', message: 'Pet renderer reload interrupted the avatar command' })
    await expect(lipsync).resolves.toBeUndefined()
    await expect(state).resolves.toBe(false)
    expect(pet.getAvatarCapabilities()).toBeNull()
    expect(sender.reloadIgnoringCache).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    await expect(pet.sendAvatarCommand(command())).resolves.toMatchObject({ status: 'rejected' })
    pet.sendToRenderer('pet:trigger-animation', 'idle')
    pet.reloadRenderer()
    pet.handleRendererReady(webContents)
    expect(sender.send).toHaveBeenLastCalledWith('pet:trigger-animation', 'idle')
  })

  it('invalidates on navigation and process exit and recovers after the existing delay', async () => {
    const { pet, sender, webContents, window } = setup(false)
    const handlers = new Map<string, (...args: any[]) => void>()
    Object.assign(sender, {
      on: vi.fn((event, handler) => { handlers.set(event, handler) }),
    })
    Object.assign(window, {
      setVisibleOnAllWorkspaces: vi.fn(), setIgnoreMouseEvents: vi.fn(),
      isAlwaysOnTop: () => true, loadURL: vi.fn(), on: vi.fn(),
    })
    vi.mocked(BrowserWindow).mockImplementation(function () { return window as unknown as BrowserWindow })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    pet.create()
    pet.handleRendererReady(webContents)
    const navigated = pet.sendAvatarCommand(command())
    handlers.get('did-start-navigation')?.({ isMainFrame: false, isSameDocument: false })
    handlers.get('did-start-navigation')?.({ isMainFrame: true, isSameDocument: true })
    expect(vi.getTimerCount()).toBe(1)
    handlers.get('did-start-navigation')?.({ isMainFrame: true, isSameDocument: false })
    await expect(navigated).resolves.toMatchObject({ status: 'dropped', message: 'Pet renderer navigation interrupted the avatar command' })
    pet.handleRendererReady(webContents)
    const crashed = pet.sendAvatarCommand(command())
    handlers.get('render-process-gone')?.({}, { reason: 'crashed' })
    await expect(crashed).resolves.toMatchObject({ status: 'dropped', message: 'Pet renderer process exited before acknowledging the avatar command' })
    pet.sendToRenderer('pet:trigger-emotion', 'happy')
    vi.advanceTimersByTime(999)
    expect(sender.reloadIgnoringCache).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(sender.reloadIgnoringCache).toHaveBeenCalledOnce()
    pet.handleRendererReady(webContents)
    expect(sender.send).toHaveBeenLastCalledWith('pet:trigger-emotion', 'happy')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('short circuits requests for unavailable or destroyed renderers', async () => {
    const { pet, sender, window } = setup(false)
    await expect(pet.startLipSync('audio.wav')).resolves.toBeUndefined()
    await expect(pet.requestPetStateAndWait()).resolves.toBe(false)
    await expect(pet.sendAvatarCommand(command())).resolves.toMatchObject({ status: 'rejected' })
    window.isDestroyed.mockReturnValue(true)
    expect(pet.handleRendererReady(sender as unknown as WebContents)).toBe(false)
    expect(sender.send).not.toHaveBeenCalled()
    const active = setup()
    active.sender.isDestroyed.mockReturnValue(true)
    await expect(active.pet.requestPetStateAndWait()).resolves.toBe(false)
    await expect(active.pet.startLipSync('audio.wav')).resolves.toBeUndefined()
    await expect(active.pet.sendAvatarCommand(command())).resolves.toMatchObject({ status: 'rejected' })
    expect(vi.getTimerCount()).toBe(0)
  })
})
