import { describe, expect, it } from 'vitest'
import { behaviorForPresentation, embodimentStateForPresentation, eventIdentity, activityPriority } from './companion-runtime-presentation'

describe('companion runtime presentation helpers', () => {
  it('maps presentation states to pet behavior and embodiment states', () => {
    expect(behaviorForPresentation('job-success')).toBe('curious')
    expect(behaviorForPresentation('offline')).toBe('sleepy')
    expect(embodimentStateForPresentation('waiting-for-permission')).toBe('waiting-permission')
    expect(embodimentStateForPresentation('job-cancelled')).toBe('error')
  })

  it('preserves activity precedence values', () => {
    expect(activityPriority.speaking).toBeGreaterThan(activityPriority.thinking)
    expect(activityPriority.idle).toBe(0)
  })

  it('accepts authoritative opportunity identity and rejects missing identity when required', () => {
    const event = { type: 'focus', tick: 4, at: '2026-12-27T00:00:00Z', job_id: 'job', request_id: 'request', frame_id: 'frame', source_kind: 'completed_turn_followup', source_id: 'source', trigger_reason: 'reason', expires_at: 1 } as any
    expect(eventIdentity(event, true)).toContain('job:request:frame:completed_turn_followup:4:2026-12-27T00:00:00Z')
    expect(eventIdentity({ type: 'focus', tick: 4, at: 'now' } as any, true)).toBeNull()
    expect(eventIdentity({ type: 'focus', tick: 4, at: 'now' } as any, false)).toBe('focus:4:now')
  })
})
