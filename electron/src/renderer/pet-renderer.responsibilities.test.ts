import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PetRenderer } from './pet-renderer'

vi.mock('./pet-renderer-core', () => ({}))
vi.mock('pixi.js/unsafe-eval', () => ({}))
vi.mock('pixi.js', () => ({}))
vi.mock('easy-live2d', () => ({ Config: {}, Priority: {} }))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('./runtime/live2d-runtime-adapter', () => ({ Live2DRuntimeAdapter: class {} }))

// Keep these assertions at the renderer boundary across the extraction.
describe('pet renderer responsibility boundaries', () => {
  let pet: PetRenderer
  const endWindowDrag = vi.fn()
  const setMouseIgnore = vi.fn()
  const reportLipSyncReady = vi.fn()
  const invoke = (method: string, ...args: unknown[]) => Reflect.get(pet, method).apply(pet, args)
  const runtime = () => ({
    startLipSync: vi.fn(async (_url: string, ready: () => void) => { ready() }),
    stopLipSync: vi.fn(), setLipSyncLevel: vi.fn(), setLipSyncViseme: vi.fn(),
    setBehaviorState: vi.fn(), setAttentionTarget: vi.fn(), destroy: vi.fn(),
  })
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    vi.clearAllMocks()
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      setTimeout, clearTimeout, innerWidth: 800, innerHeight: 600,
      live2dApi: { pet: { endWindowDrag, setMouseIgnore, reportLipSyncReady } },
    }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), {
      hidden: false, getElementById: () => ({}),
    }))
    vi.stubGlobal('navigator', { hardwareConcurrency: 8 })
    pet = new PetRenderer('stage')
    Reflect.get(pet, 'config').clickThrough = false
    Reflect.set(pet, 'emitPetEvent', vi.fn())
    Reflect.set(pet, 'applyModelTransform', vi.fn())
  })
  afterEach(() => {
    pet.destroy()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function beginDrag() {
    const canvas = Object.assign(new EventTarget(), {
      style: {}, setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
    })
    Reflect.set(pet, 'canvas', canvas)
    Reflect.set(pet, 'getCanvasPointFromClient', (x: number, y: number) => ({ x, y }))
    Reflect.set(pet, 'isPointInsideInteractionArea', () => true)
    Reflect.set(pet, 'getLive2DVisualBounds', () => ({ x: 350, y: 300, width: 100, height: 200 }))
    Object.assign(Reflect.get(pet, 'config'), { positionX: 400, positionY: 500 })
    invoke('setupModelInteractivity')
    canvas.dispatchEvent(Object.assign(new Event('pointerdown'), {
      button: 0, pointerId: 1, clientX: 10, clientY: 20, screenX: 100, screenY: 200,
    }))
  }

  it('moves a captured drag, persists and ends without a click', () => {
    const persist = vi.fn()
    const click = vi.fn()
    Reflect.set(pet, 'schedulePersistPosition', persist)
    Reflect.set(pet, 'triggerModelClick', click)
    beginDrag()
    invoke('handleWindowMouseMove', { clientX: 30, clientY: 50, screenX: 120, screenY: 230 })
    expect(Reflect.get(pet, 'config')).toMatchObject({ positionX: 420, positionY: 530, placement: 'free' })
    expect(persist).toHaveBeenCalledOnce()
    expect(Reflect.get(pet, 'emitPetEvent')).toHaveBeenCalledWith('onPetDragged', { phase: 'start', x: 420, y: 530 })
    invoke('handleWindowMouseUp', { button: 0 })
    expect(endWindowDrag).toHaveBeenCalledOnce()
    expect(click).not.toHaveBeenCalled()
    expect(Reflect.get(pet, 'emitPetEvent')).toHaveBeenCalledWith('onPetDragged', { phase: 'end', x: 420, y: 530 })
    invoke('handleWindowBlur')
    expect(endWindowDrag).toHaveBeenCalledOnce()
  })

  it('refreshes the stalled drag deadline and force releases capture after inactivity', () => {
    beginDrag()
    invoke('clearLongPressTimer') // Isolate lost-pointerup recovery from long-press menus.
    vi.advanceTimersByTime(14000)
    invoke('handleWindowMouseMove', { clientX: 30, clientY: 50, screenX: 120, screenY: 230 })
    vi.advanceTimersByTime(1000)
    expect(endWindowDrag).not.toHaveBeenCalled()
    vi.advanceTimersByTime(15000)
    expect(endWindowDrag).toHaveBeenCalledOnce()
    expect(setMouseIgnore).toHaveBeenLastCalledWith(true, true, true)
  })

  it('clears the drag watchdog on destruction without emitting a drag end', () => {
    beginDrag()
    pet.destroy()
    vi.advanceTimersByTime(30000)
    expect(endWindowDrag).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('announces speech before analysis and acknowledges readiness once even on failure', async () => {
    const live = runtime()
    Reflect.set(pet, 'live2dRuntime', live)
    live.startLipSync.mockImplementationOnce(async (_url, ready) => {
      expect(Reflect.get(pet, 'emitPetEvent')).toHaveBeenCalledWith('onSpeechStart', { audioUrl: '/voice.wav' })
      ready()
      throw new Error('analyzer failed')
    })
    await expect(pet.startLipSync('/voice.wav', 'request')).rejects.toThrow('analyzer failed')
    expect(reportLipSyncReady.mock.calls).toEqual([[{ requestId: 'request', ready: true }]])
    Reflect.get(pet, 'config').modelType = 'vrm'
    await pet.startLipSync('/voice.wav', 'unsupported')
    expect(reportLipSyncReady).toHaveBeenLastCalledWith({ requestId: 'unsupported', ready: false })
  })

  it('ignores stale speech stops after switching external sources and clamps both runtimes', () => {
    const live = runtime()
    const vrm = runtime()
    Reflect.set(pet, 'live2dRuntime', live)
    Reflect.set(pet, 'vrmRuntime', vrm)
    pet.setExternalLipSync({ source: 'tts', active: true, level: 2 })
    pet.setExternalLipSync({ source: 'microphone', active: true, level: 0.4 })
    pet.setExternalLipSync({ source: 'tts', active: false, level: 0 })
    expect(live.setLipSyncLevel.mock.calls).toEqual([[1, true], [0.4, true]])
    expect(vrm.setLipSyncLevel.mock.calls).toEqual(live.setLipSyncLevel.mock.calls)
    expect(Reflect.get(pet, 'emitPetEvent')).toHaveBeenCalledWith('onSpeechEnd', { interrupted: true, source: 'tts' })
    pet.setExternalLipSync({ source: 'microphone', active: false, level: 0 })
    expect(live.setLipSyncLevel).toHaveBeenLastCalledWith(0, false)
  })
})
