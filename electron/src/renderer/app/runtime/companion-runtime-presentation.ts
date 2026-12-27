import type { HeartbeatBehaviorEvent } from '@/../shared/agent'
import { parseProactiveOpportunityIdentity } from '@/../shared/proactive'
import type { CompanionEmbodimentState } from '@/../shared/companion-embodiment'
import type { PetBehaviorState } from '@/utils/petControl'
import type { CompanionActivity, CompanionPresentationState } from './companionRuntime'

export const activityPriority: Record<CompanionActivity, number> = {
  idle: 0,
  listening: 1,
  thinking: 2,
  executing: 3,
  speaking: 4,
}

export const behaviorForPresentation = (state: CompanionPresentationState): PetBehaviorState => {
  switch (state) {
    case 'listening': return 'waiting'
    case 'thinking': return 'thinking'
    case 'speaking': return 'speaking'
    case 'executing': return 'focused'
    case 'waiting-for-permission': return 'waiting'
    case 'interrupted': return 'interrupted'
    case 'job-success': return 'curious'
    case 'job-error': return 'reacting'
    case 'job-cancelled': return 'interrupted'
    case 'offline': return 'sleepy'
    case 'error': return 'reacting'
    default: return 'idle'
  }
}

export const embodimentStateForPresentation = (state: CompanionPresentationState): CompanionEmbodimentState => {
  switch (state) {
    case 'waiting-for-permission': return 'waiting-permission'
    case 'job-success': return 'success'
    case 'job-error':
    case 'job-cancelled': return 'error'
    default: return state
  }
}

export const eventIdentity = (event: HeartbeatBehaviorEvent, requireAuthoritativeIdentity: boolean): string | null => {
  const identity = parseProactiveOpportunityIdentity(event)
  if (!Number.isFinite(event.tick) || !event.type || !event.at) return null
  if (!identity) return requireAuthoritativeIdentity ? null : `${event.type}:${event.tick}:${event.at}`
  return `${identity.jobId}:${identity.requestId}:${identity.frameId}:${identity.sourceKind}:${event.tick}:${event.at}`
}
