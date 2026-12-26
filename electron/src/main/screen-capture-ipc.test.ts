import type { Display, Rectangle } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerIpcHandlers, type IpcContext } from './ipc-handlers'

const mocks = vi.hoisted(() => ({
  handle: vi.fn(), on: vi.fn(), getAllDisplays: vi.fn(), getPrimaryDisplay: vi.fn(),
  createFromBuffer: vi.fn(), createFromBitmap: vi.fn(), assertTrustedIpcSender: vi.fn(), error: vi.fn(),
}))
vi.mock('electron', () => ({
  app: {}, dialog: {}, shell: {}, ipcMain: { handle: mocks.handle, on: mocks.on },
  screen: { getAllDisplays: mocks.getAllDisplays, getPrimaryDisplay: mocks.getPrimaryDisplay },
  nativeImage: { createFromBuffer: mocks.createFromBuffer, createFromBitmap: mocks.createFromBitmap },
}))
vi.mock('./trusted-renderer-url', () => ({ assertTrustedIpcSender: mocks.assertTrustedIpcSender }))
vi.mock('./logger', () => ({ logger: { error: mocks.error } }))

function createImage(width = 800, height = 600, bitmap = Buffer.alloc(width * height * 4, 255)) {
  return {
    isEmpty: vi.fn(() => false), getSize: vi.fn(() => ({ width, height })),
    resize: vi.fn(({ width: w, height: h }: { width: number; height: number }) => createImage(w, h)),
    crop: vi.fn((region: Rectangle) => createImage(region.width, region.height)),
    toBitmap: vi.fn(() => bitmap), toPNG: vi.fn(() => Buffer.from('png')),
    toJPEG: vi.fn((_quality: number) => Buffer.from('jpeg')),
  }
}
const display = { id: 7, label: '', bounds: { x: 100, y: 200, width: 400, height: 300 }, scaleFactor: 2 } as Display
const event = { sender: {} }
const png = Buffer.from('original png')
const captureDisplayPng = vi.fn(async (_display: Display, _index: number) => png)
function invoke(channel: string, payload?: unknown) {
  const registration = mocks.handle.mock.calls.find(([name]) => name === channel)
  if (!registration) throw new Error(`Missing IPC handler ${channel}`)
  return registration[1](event, payload)
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.getAllDisplays.mockReturnValue([display])
  mocks.getPrimaryDisplay.mockReturnValue(display)
  mocks.createFromBuffer.mockImplementation(() => createImage())
  mocks.createFromBitmap.mockImplementation((bitmap: Buffer, size: { width: number; height: number }) =>
    createImage(size.width, size.height, bitmap))
  captureDisplayPng.mockResolvedValue(png)
  // Other context capabilities are accessed only when their handlers run.
  registerIpcHandlers({ captureDisplayPng } as IpcContext)
})

describe('screen capture IPC through registerIpcHandlers', () => {
  it('registers screenshot channels once and lists display metadata', () => {
    expect(mocks.handle.mock.calls.filter(([name]) => name.startsWith('screen:')).map(([name]) => name))
      .toEqual(['screen:list-displays', 'screen:capture', 'screen:capture-region'])
    expect(invoke('screen:list-displays')).toEqual([
      { index: 0, id: 7, label: '显示器 1', width: 400, height: 300, scaleFactor: 2, isPrimary: true },
    ])
    expect(mocks.assertTrustedIpcSender).toHaveBeenCalledWith(event)
  })
  it('preserves PNG bytes without decoding for omitted and null options', async () => {
    expect(await invoke('screen:capture')).toBe(`data:image/png;base64,${png.toString('base64')}`)
    expect(await invoke('screen:capture', null)).toBe(`data:image/png;base64,${png.toString('base64')}`)
    expect(mocks.createFromBuffer).not.toHaveBeenCalled()
    expect(captureDisplayPng).toHaveBeenCalledWith(display, 0)
  })
  it('uses the requested display and falls back to the first for invalid indexes', async () => {
    const second = { ...display, id: 8, label: 'Secondary' }
    mocks.getAllDisplays.mockReturnValue([display, second])
    await invoke('screen:capture', { displayIndex: 1 })
    expect(captureDisplayPng).toHaveBeenLastCalledWith(second, 1)
    await invoke('screen:capture', { displayIndex: 99 })
    expect(captureDisplayPng).toHaveBeenLastCalledWith(display, 0)
  })
  it('returns null without capturing when no display exists', async () => {
    mocks.getAllDisplays.mockReturnValue([])
    expect(await invoke('screen:capture')).toBeNull()
    expect(await invoke('screen:capture-region', {})).toBeNull()
    expect(captureDisplayPng).not.toHaveBeenCalled()
  })
  it('resizes before JPEG encoding and clamps quality', async () => {
    const image = createImage()
    const resized = createImage(400, 300)
    image.resize.mockReturnValue(resized)
    mocks.createFromBuffer.mockReturnValue(image)
    expect(await invoke('screen:capture', { format: 'jpeg', maxWidth: 400, quality: 100 }))
      .toBe(`data:image/jpeg;base64,${Buffer.from('jpeg').toString('base64')}`)
    expect(image.resize).toHaveBeenCalledWith({ width: 400, height: 300, quality: 'good' })
    expect(resized.toJPEG).toHaveBeenCalledWith(90)
  })
  it('maps global logical regions to HiDPI crop pixels', async () => {
    const image = createImage()
    mocks.createFromBuffer.mockReturnValue(image)
    expect(await invoke('screen:capture-region', { x: 120, y: 230, width: 40, height: 50 }))
      .toBe(`data:image/png;base64,${Buffer.from('png').toString('base64')}`)
    expect(image.crop).toHaveBeenCalledWith({ x: 40, y: 60, width: 80, height: 100 })
  })
  it('rejects invalid regions without cropping', async () => {
    const image = createImage()
    mocks.createFromBuffer.mockReturnValue(image)
    expect(await invoke('screen:capture-region', { x: 0, y: 0, width: 0, height: 10 })).toBeNull()
    expect(image.crop).not.toHaveBeenCalled()
  })
  it('applies opaque black masks at the resized image scale', async () => {
    const image = createImage()
    image.resize.mockReturnValue(createImage(400, 300))
    mocks.createFromBuffer.mockReturnValue(image)
    await invoke('screen:capture', { maxWidth: 400, privacyMasks: [{ x: 100, y: 200, width: 1, height: 1 }] })
    const [bitmap, size] = mocks.createFromBitmap.mock.calls[0]!
    expect(size).toEqual({ width: 400, height: 300 })
    expect([...bitmap.subarray(0, 8)]).toEqual([0, 0, 0, 255, 255, 255, 255, 255])
  })
  it('maps masks relative to the cropped viewport', async () => {
    await invoke('screen:capture-region', {
      x: 120, y: 230, width: 40, height: 50, privacyMasks: [{ x: 120, y: 230, width: 1, height: 1 }],
    })
    const [bitmap, size] = mocks.createFromBitmap.mock.calls[0]!
    expect(size).toEqual({ width: 80, height: 100 })
    expect([...bitmap.subarray(0, 12)]).toEqual([0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255])
  })
  it('limits masks to eight and ignores invalid or nonintersecting masks', async () => {
    await invoke('screen:capture', { privacyMasks: [
      ...Array.from({ length: 8 }, () => ({ x: 0, y: 0, width: 0, height: 1 })),
      { x: 100, y: 200, width: 1, height: 1 },
    ] })
    await invoke('screen:capture-region', {
      x: 120, y: 230, width: 40, height: 50, privacyMasks: [{ x: 300, y: 400, width: 1, height: 1 }],
    })
    expect(mocks.createFromBitmap).not.toHaveBeenCalled()
  })
  it('returns null if masking cannot produce an image', async () => {
    const empty = createImage()
    empty.isEmpty.mockReturnValue(true)
    mocks.createFromBitmap.mockReturnValue(empty)
    expect(await invoke('screen:capture', { privacyMasks: [{ x: 100, y: 200, width: 1, height: 1 }] })).toBeNull()
  })
  it('returns null for empty decoded or resized images', async () => {
    const empty = createImage()
    empty.isEmpty.mockReturnValue(true)
    mocks.createFromBuffer.mockReturnValue(empty)
    expect(await invoke('screen:capture', { format: 'jpeg' })).toBeNull()
    expect(await invoke('screen:capture-region', { x: 0, y: 0, width: 10, height: 10 })).toBeNull()
    const image = createImage()
    image.resize.mockReturnValue(empty)
    mocks.createFromBuffer.mockReturnValue(image)
    expect(await invoke('screen:capture', { maxWidth: 400 })).toBeNull()
  })
  it('logs failures and returns null for both capture channels', async () => {
    const error = new Error('capture failed')
    captureDisplayPng.mockRejectedValue(error)
    expect(await invoke('screen:capture')).toBeNull()
    expect(mocks.error).toHaveBeenCalledWith('Screenshot failed:', error)
    expect(await invoke('screen:capture-region', { x: 0, y: 0, width: 10, height: 10 })).toBeNull()
    expect(mocks.error).toHaveBeenCalledWith('Region screenshot failed:', error)
  })
  it('rejects untrusted senders before accessing displays or capturing', async () => {
    const error = new Error('untrusted')
    mocks.assertTrustedIpcSender.mockImplementation(() => { throw error })
    expect(() => invoke('screen:list-displays')).toThrow(error)
    await expect(invoke('screen:capture')).rejects.toThrow(error)
    await expect(invoke('screen:capture-region', {})).rejects.toThrow(error)
    expect(mocks.getAllDisplays).not.toHaveBeenCalled()
    expect(captureDisplayPng).not.toHaveBeenCalled()
    expect(mocks.error).not.toHaveBeenCalled()
  })
})
