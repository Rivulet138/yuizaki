import { describe, expect, it } from 'vitest'
import { formatTraceTime, toolLogFromRuntimeLoop, toolLogFromStep, toolLogTagType } from './toolLogProjection'

describe('tool log projection', () => {
  it('formats trace timestamps and status tags', () => {
    expect(formatTraceTime('2026-12-26T12:34:56.789Z')).toBe('12:34:56')
    expect(formatTraceTime()).toBe('-')
    expect(toolLogTagType('failed')).toBe('danger')
    expect(toolLogTagType('completed')).toBe('info')
    expect(toolLogTagType('success')).toBe('success')
  })

  it('projects step and runtime loop records into display logs', () => {
    const step = toolLogFromStep({
      timestamp: '2026-12-26T12:34:56Z',
      kind: 'tool',
      status: 'failed',
      tool: 'read_file',
      error: 'denied',
    }, (key, params) => `${key}:${String(params?.error || '')}`)
    expect(step.text).toBe('read_file · tools.log.stepFailed:denied')
    expect(step.actionStatus).toBe('failed')

    expect(toolLogFromRuntimeLoop({
      timestamp: '2026-12-26T12:34:56Z',
      session_id: 'session-1',
      stage: 'tool_call',
      status: 'completed',
      summary: 'done',
      data: { capability_id: 'read_file', verificationStatus: 'verified' },
    })?.actionStatus).toBe('verified')
    expect(toolLogFromRuntimeLoop({
      timestamp: '2026-12-26T12:34:56Z',
      session_id: 'session-1',
      stage: 'reasoning',
      status: 'completed',
      summary: 'skip',
    })).toBeNull()
  })
})
