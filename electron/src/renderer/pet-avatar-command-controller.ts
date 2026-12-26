import {
  normalizeAvatarCommand,
  resolveAvatarActionFallback,
  resolveReducedMotionAvatarAction,
  validateAvatarCommandAgainstCapabilities,
  type AvatarAction,
  type AvatarActionType,
  type AvatarCapabilitySnapshot,
  type AvatarCommand,
  type AvatarCommandResult,
} from '../shared/avatar-command'
import type {
  PetEmbodimentCoordinator,
  PetEmbodimentChannel,
} from './pet-embodiment-coordinator'
import type { PetRuntimeAdapter } from './runtime/pet-runtime-adapter'
import { mapAvatarBehaviorToPetBehavior } from './pet-behavior-mapping'

type AvatarCommandRuntime = Pick<PetRuntimeAdapter, 'modelType' | 'getCapabilities' | 'executeAvatarAction'>

type AvatarCancelableActionType = Exclude<AvatarActionType, 'cancel'>
type AvatarCapabilityValidation = ReturnType<typeof validateAvatarCommandAgainstCapabilities>

type ScheduledAvatarCommand = {
  command: AvatarCommand
  timer: number
  startAt: number
}

type ActiveAvatarCommand = {
  streamId: string
  priority: number
  until: number
  channels: Set<AvatarCancelableActionType>
}

export interface PetAvatarCommandControllerOptions {
  getRuntime: () => AvatarCommandRuntime | null
  reportCapabilities: (capabilities: AvatarCapabilitySnapshot | null) => void
  reportCommandResult: (result: AvatarCommandResult) => void
  embodiment: Pick<PetEmbodimentCoordinator,
    'requestBehavior' | 'beginTransient' | 'cancelOwner' | 'cancelCommandClaims' | 'refresh'>
}

/** Coordinates validated avatar commands without coupling them to renderer lifecycle code. */
export class PetAvatarCommandController {
  private readonly getRuntime: () => AvatarCommandRuntime | null
  private readonly reportCapabilities: (capabilities: AvatarCapabilitySnapshot | null) => void
  private readonly reportCommandResult: (result: AvatarCommandResult) => void
  private readonly embodiment: PetAvatarCommandControllerOptions['embodiment']
  private avatarCapabilities: AvatarCapabilitySnapshot | null = null
  private readonly avatarLastSequences = new Map<string, number>()
  private readonly avatarScheduledCommands = new Map<string, ScheduledAvatarCommand>()
  private readonly avatarActiveCommands = new Map<string, ActiveAvatarCommand>()
  private readonly avatarQueueTailByStream = new Map<string, number>()

  constructor(options: PetAvatarCommandControllerOptions) {
    this.getRuntime = options.getRuntime
    this.reportCapabilities = options.reportCapabilities
    this.reportCommandResult = options.reportCommandResult
    this.embodiment = options.embodiment
  }

  publishCapabilities(): void {
    const runtime = this.getRuntime()
    if (!runtime) return
    this.avatarCapabilities = runtime.getCapabilities()
    this.reportCapabilities(this.avatarCapabilities)
  }

  clearCapabilities(): void {
    this.avatarCapabilities = null
    this.reportCapabilities(null)
  }

  executeAvatarCommand(data: unknown): void {
    const input = data as AvatarCommand
    const now = Date.now()
    const normalized = normalizeAvatarCommand(input, now)
    if (!normalized.command) {
      this.reportCommandResult({
        commandId: typeof input?.id === 'string' ? input.id : 'unknown',
        sequence: Number.isInteger(input?.sequence) ? input.sequence : -1,
        status: normalized.status,
        message: normalized.errors.join('; '),
        at: now,
      })
      return
    }

    const command = normalized.command
    const lastSequence = this.avatarLastSequences.get(command.streamId) ?? -1
    if (command.sequence <= lastSequence) {
      this.reportCommandResult({
        commandId: command.id,
        sequence: command.sequence,
        status: 'dropped',
        message: 'Avatar command sequence is stale',
        at: now,
      })
      return
    }

    const runtime = this.getRuntime()
    const capabilities = this.avatarCapabilities ?? runtime?.getCapabilities() ?? null
    if (!runtime || !capabilities) {
      this.reportCommandResult({
        commandId: command.id,
        sequence: command.sequence,
        status: 'rejected',
        message: 'Pet model is not ready',
        at: now,
      })
      return
    }

    const capabilityResult = validateAvatarCommandAgainstCapabilities(command, capabilities)
    if (capabilityResult.status === 'rejected') {
      this.reportCommandResult({
        commandId: command.id,
        sequence: command.sequence,
        status: 'rejected',
        capabilityRevision: capabilities.revision,
        message: capabilityResult.message,
        at: now,
      })
      return
    }

    this.pruneAvatarCommands(now)
    const activePriority = Math.max(
      0,
      ...Array.from(this.avatarActiveCommands.values())
        .filter((active) => active.until > now)
        .map((active) => active.priority),
    )
    if (command.interrupt === 'ignore' && command.priority <= activePriority) {
      this.reportCommandResult({
        commandId: command.id,
        sequence: command.sequence,
        status: 'dropped',
        capabilityRevision: capabilities.revision,
        message: 'Lower-priority avatar command ignored',
        at: now,
      })
      return
    }

    this.avatarLastSequences.set(command.streamId, command.sequence)
    if (command.interrupt === 'replace') this.cancelAvatarCommands(runtime)

    const startAt = Math.max(now, command.startAt ?? now)
    if (command.expiresAt !== undefined && startAt > command.expiresAt) {
      this.reportCommandResult({
        commandId: command.id,
        sequence: command.sequence,
        status: 'dropped',
        capabilityRevision: capabilities.revision,
        message: 'Avatar command expired before its scheduled start',
        at: now,
      })
      return
    }

    const queueStart = command.interrupt === 'queue'
      ? Math.max(startAt, this.avatarQueueTail(command.streamId))
      : startAt
    const durationMs = this.avatarCommandDuration(command)
    this.avatarQueueTailByStream.set(command.streamId, queueStart + durationMs)
    if (queueStart > now) {
      const timer = window.setTimeout(() => {
        this.avatarScheduledCommands.delete(command.id)
        if (command.expiresAt !== undefined && Date.now() > command.expiresAt) {
          this.reportCommandResult({
            commandId: command.id,
            sequence: command.sequence,
            status: 'dropped',
            message: 'Avatar command delivery lease expired before execution',
            at: Date.now(),
          })
          return
        }
        this.runAvatarCommand(command, runtime, capabilities, capabilityResult)
      }, queueStart - now)
      this.avatarScheduledCommands.set(command.id, { command, timer, startAt: queueStart })
      this.reportCommandResult({
        commandId: command.id,
        sequence: command.sequence,
        status: 'accepted',
        capabilityRevision: capabilities.revision,
        at: now,
      })
      return
    }
    this.runAvatarCommand(command, runtime, capabilities, capabilityResult)
  }

  clearScheduling(): void {
    for (const scheduled of this.avatarScheduledCommands.values()) window.clearTimeout(scheduled.timer)
    this.avatarScheduledCommands.clear()
    this.avatarActiveCommands.clear()
    this.avatarQueueTailByStream.clear()
    this.embodiment.cancelCommandClaims()
  }

  private avatarQueueTail(streamId: string): number {
    return this.avatarQueueTailByStream.get(streamId) ?? Date.now()
  }

  private avatarCommandDuration(command: AvatarCommand): number {
    return Math.max(16, ...command.actions.map((action) => {
      switch (action.type) {
        case 'behavior': return action.durationMs ?? 800
        case 'affect': return action.decayMs ?? 1200
        case 'gaze': return action.holdMs ?? 800
        case 'expression': return (action.fadeInMs ?? 160) + (action.fadeOutMs ?? 1200)
        case 'parameterPatch': return action.durationMs ?? 600
        case 'motion': return 1000
        case 'viseme': return 120
        case 'cancel': return 16
      }
    }))
  }

  private runAvatarCommand(
    command: AvatarCommand,
    runtime: AvatarCommandRuntime,
    capabilities: AvatarCapabilitySnapshot,
    capabilityResult: AvatarCapabilityValidation,
  ): void {
    let degraded = capabilityResult.status === 'degraded'
    const unsupported = new Set(capabilityResult.unsupportedActionIndexes)
    const channels = new Set<AvatarCancelableActionType>()
    const messages: string[] = []
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

    command.actions.forEach((action, index) => {
      let effectiveAction: AvatarAction
      if (unsupported.has(index)) {
        const fallback = resolveAvatarActionFallback(action, capabilities)
        degraded = true
        if (!fallback.action) {
          if (fallback.message) messages.push(fallback.message)
          return
        }
        effectiveAction = fallback.action
        if (fallback.message) messages.push(fallback.message)
      } else {
        const resolved = resolveAvatarActionFallback(action, capabilities)
        if (!resolved.action) {
          degraded = true
          if (resolved.message) messages.push(resolved.message)
          return
        }
        effectiveAction = resolved.action
        if (resolved.degraded) {
          degraded = true
          if (resolved.message) messages.push(resolved.message)
        }
      }

      if (reducedMotion) {
        const comfort = resolveReducedMotionAvatarAction(effectiveAction)
        if (comfort.degraded) {
          degraded = true
          if (comfort.message) messages.push(comfort.message)
        }
        if (!comfort.action) return
        effectiveAction = comfort.action
      }

      if (effectiveAction.type === 'cancel') {
        this.cancelAvatarTarget(effectiveAction, runtime)
        return
      }
      channels.add(effectiveAction.type)
      if (effectiveAction.type === 'behavior') {
        this.embodiment.requestBehavior(mapAvatarBehaviorToPetBehavior(effectiveAction.behavior), effectiveAction.durationMs ?? 0, command.id)
        return
      }
      if (effectiveAction.type === 'gaze') {
        this.embodiment.beginTransient('gaze', effectiveAction.holdMs ?? 800, command.id)
      } else if (effectiveAction.type === 'expression') {
        this.embodiment.beginTransient('expression', (effectiveAction.fadeInMs ?? 160) + (effectiveAction.fadeOutMs ?? 1200), command.id)
      } else if (effectiveAction.type === 'affect') {
        this.embodiment.beginTransient('expression', effectiveAction.decayMs ?? 1200, command.id)
      } else if (effectiveAction.type === 'viseme') {
        if (effectiveAction.active === false) this.embodiment.cancelOwner(command.id, 'viseme')
        else this.embodiment.beginTransient('viseme', 120, command.id)
      }
      const result = runtime.executeAvatarAction(effectiveAction)
      if (result.status !== 'completed') {
        degraded = true
        if (result.message) messages.push(result.message)
      }
    })

    if (channels.size > 0) {
      this.avatarActiveCommands.set(command.id, {
        streamId: command.streamId,
        priority: command.priority,
        until: Date.now() + this.avatarCommandDuration(command),
        channels,
      })
    }
    this.reportCommandResult({
      commandId: command.id,
      sequence: command.sequence,
      status: degraded ? 'degraded' : 'accepted',
      modelType: runtime.modelType,
      capabilityRevision: capabilities.revision,
      ...(capabilityResult.unsupportedActionIndexes.length > 0
        ? { unsupportedActionIndexes: capabilityResult.unsupportedActionIndexes }
        : {}),
      ...(messages.length > 0 ? { message: messages.join('; ') } : {}),
      at: Date.now(),
    })
  }

  private pruneAvatarCommands(now: number): void {
    for (const [commandId, active] of this.avatarActiveCommands) {
      if (active.until <= now) this.avatarActiveCommands.delete(commandId)
    }
    for (const [streamId, tail] of this.avatarQueueTailByStream) {
      if (tail <= now) this.avatarQueueTailByStream.delete(streamId)
    }
  }

  private cancelAvatarCommands(runtime: AvatarCommandRuntime): void {
    this.clearScheduling()
    runtime.executeAvatarAction({ type: 'cancel' })
    this.embodiment.refresh()
  }

  private cancelAvatarTarget(action: Extract<AvatarAction, { type: 'cancel' }>, runtime: AvatarCommandRuntime): void {
    if (action.commandId) {
      const scheduled = this.avatarScheduledCommands.get(action.commandId)
      if (scheduled) {
        window.clearTimeout(scheduled.timer)
        this.avatarScheduledCommands.delete(action.commandId)
      }
      const active = this.avatarActiveCommands.get(action.commandId)
      if (active) {
        let channels: AvatarCancelableActionType[]
        if (!action.channel) channels = [...active.channels]
        else if (active.channels.has(action.channel)) channels = [action.channel]
        else channels = []
        for (const channel of channels) runtime.executeAvatarAction({ type: 'cancel', channel })
        if (!action.channel) this.avatarActiveCommands.delete(action.commandId)
        else active.channels.delete(action.channel)
      }
      const embodimentChannel = this.mapEmbodimentChannel(action.channel)
      if (!action.channel) this.embodiment.cancelOwner(action.commandId)
      else if (embodimentChannel) this.embodiment.cancelOwner(action.commandId, embodimentChannel)
      return
    }
    const embodimentChannel = this.mapEmbodimentChannel(action.channel)
    if (!action.channel) this.embodiment.cancelCommandClaims()
    else if (embodimentChannel) this.embodiment.cancelCommandClaims(embodimentChannel)
    runtime.executeAvatarAction(action)
    this.embodiment.refresh()
  }

  private mapEmbodimentChannel(channel: AvatarActionType | undefined): PetEmbodimentChannel | undefined {
    if (channel === 'affect' || channel === 'expression') return 'expression'
    if (channel === 'behavior' || channel === 'gaze' || channel === 'viseme') return channel
    return undefined
  }
}
