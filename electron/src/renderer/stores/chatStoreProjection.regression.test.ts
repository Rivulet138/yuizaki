import { describe, expect, it, vi } from 'vitest'
import { mergeAgentStep, projectHistoryMessages, readTraceMetadata } from './chatStoreProjection'

vi.mock('@/i18n', () => ({ t: (key: string) => key }))

describe('chat store message projection regressions', () => {
  it('projects nested tool steps and memory metadata while retaining raw traces', () => {
    const tool = [{ step_results: [null, { step_id: 's1', tool: 'search', success: false, duration_ms: '2.6', artifact_count: '0', result_summary: 'result', job_id: 'j1' }] }]
    const memory = [{ score: 0.8, doc: { id: 'm1', content: 'remember', metadata: { confidence: 2, trace_id: 'trace1', correction_state: 'corrected' } } }]
    expect(readTraceMetadata({ actions: [
      { type: 'tool_trace', payload: tool },
      { type: 'memory_trace', payload: memory },
    ] })).toEqual({
      tool_trace: tool,
      memory_trace: memory,
      agentSteps: [{ id: 's1', title: 'search', tool: 'search', status: 'failed', durationMs: 3, artifactCount: 0, resultSummary: 'result', jobId: 'j1' }],
      memorySources: [{ id: 'm1', text: 'remember', score: 0.8, confidence: 1, traceId: 'trace1', correctionState: 'corrected' }],
    })
    expect(readTraceMetadata({ tool_trace: [], memory_trace: [], actions: [{ type: 'tool_trace', payload: tool }] })).toBeNull()
    expect(readTraceMetadata(null)).toBeNull()
  })

  it('merges job updates by identity without mutating existing steps', () => {
    const steps = [{ id: 'old', title: 'running', status: 'running', jobId: 'j1', tool: 'search' }]
    const update = { id: 'new', title: 'done', status: 'completed', jobId: 'j1' }
    expect(mergeAgentStep(steps, update)).toEqual([{ ...steps[0], ...update }])
    expect(steps[0]?.status).toBe('running')
    expect(mergeAgentStep(undefined, update)).toEqual([update])
    expect(mergeAgentStep(steps, { id: 'old', title: 'failed', status: 'failed' })).toHaveLength(1)
  })

  it('projects history IDs, timestamps and existing traces without normalizing them again', () => {
    const trace = [{ step_results: [{ tool: 'search' }] }]
    const agentSteps = [{ id: 's1', title: 'saved title', status: 'recorded' }]
    const memorySources = [{ id: 'm1', text: 'saved memory' }]
    expect(projectHistoryMessages([
      { id: 0, role: 'user', content: 'question', timestamp: '' },
      { id: 'a1', role: 'assistant', content: 'answer', timestamp: 'saved-time', request_id: 'r1', tool_trace: trace, memory_trace: [], agentSteps, memorySources },
      { id: null, role: 'system', content: 'context' },
    ])).toEqual([
      { id: 0, role: 'user', content: 'question', timestamp: null },
      { id: 'a1', role: 'assistant', content: 'answer', timestamp: 'saved-time', request_id: 'r1', tool_trace: trace, memory_trace: [], agentSteps, memorySources },
      { id: undefined, role: 'system', content: 'context', timestamp: null },
    ])
    expect(projectHistoryMessages(undefined)).toEqual([])
  })
})
