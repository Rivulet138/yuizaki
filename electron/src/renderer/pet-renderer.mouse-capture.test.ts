import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PetRenderer } from './pet-renderer'

vi.mock('./pet-renderer-core', () => ({ getCanvasPointFromClient: vi.fn() }))
vi.mock('pixi.js/unsafe-eval', () => ({}))
vi.mock('pixi.js', () => ({}))
vi.mock('easy-live2d', () => ({ Config: {}, Priority: {} }))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('./runtime/live2d-runtime-adapter', () => ({ Live2DRuntimeAdapter: class {} }))

describe('pet renderer mouse capture coordination', () => {
  let pet: PetRenderer
  const setMouseIgnore = vi.fn()
  const invoke = (method: string, ...args: unknown[]) => Reflect.get(pet, method).apply(pet, args)
  const request = (ignore: boolean, immediate = false, force = false) =>
    invoke('requestMousePassthrough', ignore, 'test', immediate, force)
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    vi.clearAllMocks()
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      setTimeout, clearTimeout, live2dApi: { pet: { setMouseIgnore } },
    }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), { getElementById: () => ({}) }))
    vi.stubGlobal('navigator', { hardwareConcurrency: 8 })
    pet = new PetRenderer('stage')
    Reflect.get(pet, 'config').clickThrough = false
  })
  afterEach(() => {
    pet.destroy()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  it('deduplicates requests and delays a switch within the 140ms interval', () => {
    request(false)
    request(false)
    request(true)
    expect(setMouseIgnore.mock.calls).toEqual([[false, false]])
    vi.advanceTimersByTime(139)
    expect(setMouseIgnore).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(setMouseIgnore.mock.calls).toEqual([[false, false], [true, true]])
  })
  it('preserves pending switches when a request matches the cached state', () => {
    request(false)
    request(true)
    request(false)
    vi.advanceTimersByTime(140)
    expect(setMouseIgnore).toHaveBeenLastCalledWith(true, true)
  })
  it('honors drag cooldown for immediate requests and bypasses it for force recovery', () => {
    Reflect.set(pet, 'dragCooldownUntil', 1180)
    request(false, true)
    expect(setMouseIgnore).not.toHaveBeenCalled()
    request(false, true, true)
    request(false, true, true)
    expect(setMouseIgnore.mock.calls).toEqual([[false, false, true], [false, false, true]])
  })
  it('cancels a delayed switch when forced recovery reasserts the cached state', () => {
    request(false)
    request(true)
    request(false, true, true)
    vi.advanceTimersByTime(140)
    expect(setMouseIgnore.mock.calls).toEqual([[false, false], [false, false, true]])
  })
  it('uses captured-state hysteresis and synchronizes hovering and cursor policy', () => {
    const canvas = { style: { cursor: '' } }
    Reflect.set(pet, 'canvas', canvas)
    const point = vi.fn(() => ({ x: 10, y: 20 }))
    const hit = vi.fn(() => true)
    Reflect.set(pet, 'getCanvasPointFromClient', point)
    Reflect.set(pet, 'isPointInsideInteractionArea', hit)
    invoke('syncMouseCaptureFromPoint', 30, 40, 'test')
    expect(point).toHaveBeenCalledWith(30, 40)
    expect(hit).toHaveBeenLastCalledWith(10, 20, 0)
    expect(Reflect.get(pet, 'modelHovering')).toBe(true)
    expect(canvas.style.cursor).toBe('pointer')
    Reflect.set(pet, 'interactMode', true)
    invoke('syncMouseCaptureFromPoint', 30, 40, 'test')
    expect(hit).toHaveBeenLastCalledWith(10, 20, 7)
    expect(canvas.style.cursor).toBe('grab')
    Reflect.get(pet, 'config').locked = true
    invoke('updateCursor', true)
    expect(canvas.style.cursor).toBe('pointer')
  })
  it('keeps capture unchanged if client coordinates cannot be converted', () => {
    Reflect.set(pet, 'getCanvasPointFromClient', () => null)
    invoke('syncMouseCaptureFromPoint', 30, 40, 'test')
    expect(setMouseIgnore).not.toHaveBeenCalled()
  })
  it('forces click-through and clears hovering without hit testing', () => {
    request(false)
    Reflect.get(pet, 'config').clickThrough = true
    Reflect.set(pet, 'modelHovering', true)
    const hit = vi.fn()
    Reflect.set(pet, 'getCanvasPointFromClient', hit)
    invoke('syncMouseCaptureFromPoint', 30, 40, 'test')
    expect(setMouseIgnore).toHaveBeenLastCalledWith(true, true)
    expect(Reflect.get(pet, 'modelHovering')).toBe(false)
    expect(hit).not.toHaveBeenCalled()
    request(false, true, true)
    expect(setMouseIgnore).toHaveBeenLastCalledWith(true, true, true)
  })
  it('uses interaction mode without a last point and leaves active drags alone', () => {
    Reflect.set(pet, 'interactMode', true)
    invoke('syncMouseCaptureFromLastPoint', 'test', true)
    expect(setMouseIgnore).toHaveBeenLastCalledWith(false, false)
    setMouseIgnore.mockClear()
    Reflect.set(pet, 'isDraggingWindow', true)
    Reflect.set(pet, 'interactMode', false)
    invoke('syncMouseCaptureFromLastPoint', 'test', true)
    expect(setMouseIgnore).not.toHaveBeenCalled()
  })
  it('cancels a pending passthrough switch on destruction', () => {
    request(false)
    request(true)
    pet.destroy()
    vi.advanceTimersByTime(140)
    expect(setMouseIgnore.mock.calls).toEqual([[false, false]])
  })
})

