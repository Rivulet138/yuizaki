import type { CompanionEventEnvelope, CompanionEventScope } from '@/../shared/companion-event'
import { activityPriority } from './companion-runtime-presentation'
import type {
  CompanionActivity,
  CompanionRuntimeController,
  CompanionRuntimeEvent,
  CompanionRuntimeSource,
} from './companionRuntime'

let installedController: CompanionRuntimeController | null = null
const publisherSequences = new Map<CompanionRuntimeSource, number>()

export const installCompanionRuntimeController = (controller: CompanionRuntimeController) => {
  installedController = controller
}

export const nextCompanionRuntimeSequence = (source: CompanionRuntimeSource): number => {
  const next = (publisherSequences.get(source) ?? 0) + 1
  publisherSequences.set(source, next)
  return next
}

export const publishCompanionRuntimeEvent = (event: Omit<CompanionRuntimeEvent, 'sequence'> & { sequence?: number }) =>
  installedController?.publish({ ...event, sequence: event.sequence ?? nextCompanionRuntimeSequence(event.source) }) ?? Promise.resolve(false)

export const publishCompanionJobEvent = (event: CompanionEventEnvelope, scope?: CompanionEventScope) =>
  installedController?.publishJob(event, scope ?? {}) ?? Promise.resolve(false)

export const publishCompanionInterrupt = (source: CompanionRuntimeSource) =>
  installedController?.interrupt(source, nextCompanionRuntimeSequence(source)) ?? Promise.resolve(false)

export const getCompanionInterruptionEpoch = () => installedController?.state.interruptionEpoch ?? 0

export const compareCompanionActivity = (left: CompanionActivity, right: CompanionActivity) =>
  activityPriority[left] - activityPriority[right]
