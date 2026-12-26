import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarCapabilitySnapshot, AvatarCommand } from '../shared/avatar-command'
import { PetAvatarCommandController, type PetAvatarCommandControllerOptions } from './pet-avatar-command-controller'
import { PetEmbodimentCoordinator } from './pet-embodiment-coordinator'

const command = (overrides: Partial<AvatarCommand> = {}): AvatarCommand => ({
  version: 1, id: 'first', streamId: 'chat', sequence: 0,
  issuedAt: Date.now(), priority: 50, interrupt: 'queue',
  actions: [{ type: 'gaze', target: { x: 0.2, y: 0.3 }, holdMs: 100 }],
  ...overrides,
})

const setup = () => {
  const capabilities: AvatarCapabilitySnapshot = {
    revision: 'revision-1', modelType: 'live2d', modelId: 'pet', generatedAt: Date.now(),
    actions: {
      behavior: true, affect: true, gaze: true, motion: true,
      expression: true, parameterPatch: true, viseme: true, cancel: true,
    },
    expressions: ['happy'], motions: [{ group: 'Idle', index: 0 }], parameters: [],
  }
  const runtime = {
    modelType: 'live2d' as const,
    getCapabilities: vi.fn(() => capabilities),
    executeAvatarAction: vi.fn(() => ({ status: 'completed' as const })),
  }
  const embodiment = new PetEmbodimentCoordinator({ applyBehavior: vi.fn() })
  const requestBehavior = vi.spyOn(embodiment, 'requestBehavior')
  const cancelOwner = vi.spyOn(embodiment, 'cancelOwner')
  const cancelCommandClaims = vi.spyOn(embodiment, 'cancelCommandClaims')
  const reportCapabilities = vi.fn()
  const reportCommandResult = vi.fn()
  const getRuntime = vi.fn<PetAvatarCommandControllerOptions['getRuntime']>(() => runtime)
  const controller = new PetAvatarCommandController({
    getRuntime, reportCapabilities, reportCommandResult, embodiment,
  })
  return {
    controller, runtime, getRuntime, capabilities, reportCapabilities,
    reportCommandResult, requestBehavior, cancelOwner, cancelCommandClaims,
  }
}

describe('PetAvatarCommandController', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10000)
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: false }) })
  })
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('publishes and clears capabilities before reading a fresh snapshot', () => {
    const { controller, capabilities, reportCapabilities, reportCommandResult } = setup()
    controller.publishCapabilities()
    expect(reportCapabilities).toHaveBeenLastCalledWith(capabilities)
    controller.clearCapabilities()
    expect(reportCapabilities).toHaveBeenLastCalledWith(null)
    capabilities.revision = 'revision-2'
    controller.executeAvatarCommand(command({ capabilityRevision: 'revision-2' }))
    expect(reportCommandResult).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'accepted', capabilityRevision: 'revision-2',
    }))
  })

  it('rejects invalid input and an unavailable model without executing actions', () => {
    const { controller, getRuntime, runtime, reportCommandResult } = setup()
    controller.executeAvatarCommand(null)
    expect(reportCommandResult).toHaveBeenLastCalledWith(expect.objectContaining({
      commandId: 'unknown', sequence: -1, status: 'rejected',
    }))
    getRuntime.mockReturnValue(null)
    controller.executeAvatarCommand(command())
    expect(reportCommandResult).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'rejected', message: 'Pet model is not ready',
    }))
    expect(runtime.executeAvatarAction).not.toHaveBeenCalled()
  })

  it('rejects a stale capability revision without consuming the sequence', () => {
    const { controller, reportCommandResult } = setup()
    controller.executeAvatarCommand(command({ capabilityRevision: 'old' }))
    expect(reportCommandResult).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'rejected' }))
    controller.executeAvatarCommand(command())
    expect(reportCommandResult).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'accepted' }))
  })

  it('preserves stale sequence guards per stream after clearing scheduling', () => {
    const { controller, runtime, reportCommandResult } = setup()
    controller.executeAvatarCommand(command())
    controller.clearScheduling()
    controller.executeAvatarCommand(command())
    expect(reportCommandResult).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'dropped', message: 'Avatar command sequence is stale',
    }))
    controller.executeAvatarCommand(command({ id: 'other', streamId: 'other' }))
    expect(runtime.executeAvatarAction).toHaveBeenCalledTimes(2)
  })

  it('queues one stream behind active work while allowing another stream immediately', () => {
    const { controller, runtime } = setup()
    controller.executeAvatarCommand(command())
    controller.executeAvatarCommand(command({ id: 'second', sequence: 1 }))
    controller.executeAvatarCommand(command({ id: 'other', streamId: 'other' }))
    expect(runtime.executeAvatarAction).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(99)
    expect(runtime.executeAvatarAction).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(runtime.executeAvatarAction).toHaveBeenCalledTimes(3)
  })

  it('drops queued delivery after its lease expires', () => {
    const { controller, runtime, reportCommandResult } = setup()
    controller.executeAvatarCommand(command())
    controller.executeAvatarCommand(command({ id: 'expired', sequence: 1, expiresAt: Date.now() + 50 }))
    vi.advanceTimersByTime(100)
    expect(runtime.executeAvatarAction).toHaveBeenCalledTimes(1)
    expect(reportCommandResult).toHaveBeenLastCalledWith(expect.objectContaining({
      commandId: 'expired', status: 'dropped',
      message: 'Avatar command delivery lease expired before execution',
    }))
  })

  it('replaces pending work and cancels command claims before executing the new action', () => {
    const { controller, runtime, cancelCommandClaims } = setup()
    controller.executeAvatarCommand(command({ startAt: Date.now() + 500 }))
    controller.executeAvatarCommand(command({ id: 'replacement', sequence: 1, interrupt: 'replace' }))
    expect(cancelCommandClaims).toHaveBeenCalledOnce()
    expect(runtime.executeAvatarAction).toHaveBeenNthCalledWith(1, { type: 'cancel' })
    vi.advanceTimersByTime(500)
    expect(runtime.executeAvatarAction).toHaveBeenCalledTimes(2)
  })

  it('ignores lower priority work until the active priority expires', () => {
    const { controller, runtime, reportCommandResult } = setup()
    controller.executeAvatarCommand(command({ priority: 80 }))
    const ignored = command({ id: 'ignored', streamId: 'other', priority: 40, interrupt: 'ignore' })
    controller.executeAvatarCommand(ignored)
    expect(reportCommandResult).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'dropped' }))
    vi.advanceTimersByTime(100)
    controller.executeAvatarCommand(ignored)
    expect(runtime.executeAvatarAction).toHaveBeenCalledTimes(2)
  })

  it('cancels a scheduled command by owner without executing its action', () => {
    const { controller, runtime, cancelOwner } = setup()
    controller.executeAvatarCommand(command({ startAt: Date.now() + 500 }))
    controller.executeAvatarCommand(command({
      id: 'cancel', streamId: 'control', actions: [{ type: 'cancel', commandId: 'first' }],
    }))
    expect(cancelOwner).toHaveBeenCalledWith('first')
    vi.advanceTimersByTime(500)
    expect(runtime.executeAvatarAction).not.toHaveBeenCalled()
  })

  it('cancels an active affect channel through the expression claim', () => {
    const { controller, runtime, cancelOwner } = setup()
    controller.executeAvatarCommand(command({ actions: [{ type: 'affect', emotion: 'happy', decayMs: 100 }] }))
    controller.executeAvatarCommand(command({
      id: 'cancel', streamId: 'control',
      actions: [{ type: 'cancel', commandId: 'first', channel: 'affect' }],
    }))
    expect(runtime.executeAvatarAction).toHaveBeenLastCalledWith({ type: 'cancel', channel: 'affect' })
    expect(cancelOwner).toHaveBeenCalledWith('first', 'expression')
  })

  it('clears pending work and queue tails while preserving sequence history', () => {
    const { controller, runtime, cancelCommandClaims } = setup()
    controller.executeAvatarCommand(command({ startAt: Date.now() + 500 }))
    controller.clearScheduling()
    expect(cancelCommandClaims).toHaveBeenCalledOnce()
    controller.executeAvatarCommand(command({ id: 'next', sequence: 1 }))
    vi.advanceTimersByTime(500)
    expect(runtime.executeAvatarAction).toHaveBeenCalledTimes(1)
  })

  it('maps behavior through embodiment and reports unavailable expressions as degraded', () => {
    const { controller, runtime, requestBehavior, reportCommandResult } = setup()
    controller.executeAvatarCommand(command({ actions: [
      { type: 'behavior', behavior: 'speak', durationMs: 100 },
      { type: 'expression', name: 'missing' },
    ] }))
    expect(requestBehavior).toHaveBeenCalledWith('speaking', 100, 'first')
    expect(runtime.executeAvatarAction).not.toHaveBeenCalled()
    expect(reportCommandResult).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'degraded', unsupportedActionIndexes: [1],
    }))
  })

  it('honors reduced motion before requesting behavior or executing gaze', () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    const { controller, runtime, requestBehavior, reportCommandResult } = setup()
    controller.executeAvatarCommand(command({ actions: [
      { type: 'behavior', behavior: 'react', durationMs: 100 },
      { type: 'gaze', target: { x: 0.2, y: 0.3 } },
    ] }))
    expect(requestBehavior).toHaveBeenCalledWith('focused', 100, 'first')
    expect(runtime.executeAvatarAction).not.toHaveBeenCalled()
    expect(reportCommandResult).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'degraded' }))
  })
})
