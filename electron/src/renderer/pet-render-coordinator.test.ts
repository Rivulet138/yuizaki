import { afterEach, describe, expect, it, vi } from 'vitest'
import { PetRenderCoordinator } from './pet-render-coordinator'

describe('pet render coordination', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('switches the ticker and VRM policy to idle and back on activity', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    vi.stubGlobal('window', { setTimeout, clearTimeout })
    const ticker = { start: vi.fn(), stop: vi.fn(), maxFPS: 60, minFPS: 30 }
    const runtime = { setRenderPolicy: vi.fn() }
    const onIdle = vi.fn()
    const coordinator = new PetRenderCoordinator({
      hardwareConcurrency: 8,
      getTicker: () => ticker,
      getVrmRuntime: () => runtime,
      isHidden: () => false,
      getMetrics: () => null,
      onIdle,
      debug: vi.fn(),
    })
    coordinator.initialize(ticker)
    coordinator.start()
    vi.advanceTimersByTime(30000)
    expect(ticker.maxFPS).toBe(30)
    expect(runtime.setRenderPolicy).toHaveBeenLastCalledWith({ targetFps: 30, paused: false })
    expect(onIdle).toHaveBeenCalledWith('idle-30s')
    coordinator.markActivity('pointer')
    expect(ticker.maxFPS).toBe(60)
    expect(runtime.setRenderPolicy).toHaveBeenLastCalledWith({ targetFps: 60, paused: false })
    coordinator.stop()
  })
})
