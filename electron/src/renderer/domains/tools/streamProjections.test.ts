import { describe, expect, it } from 'vitest'
import { getStreamSubscriptionStatusLabel, indexStreamDrafts, isStreamPreviewExecutionReady } from './streamProjections'

const translate = (key: string, params?: Record<string, string | number | boolean | null | undefined>) => (
  params ? `${key}:${JSON.stringify(params)}` : key
)

describe('stream projections', () => {
  it('indexes only drafts with event ids', () => {
    const indexed = indexStreamDrafts([
      { draftId: 'a', eventId: 'event-a', workspaceId: 'w', sessionId: 's', requestId: 'r', status: 'generated' },
      { draftId: 'b', eventId: '', workspaceId: 'w', sessionId: 's', requestId: 'r', status: 'failed' },
    ])
    expect(indexed.size).toBe(1)
    expect(indexed.get('event-a')?.draftId).toBe('a')
  })

  it('checks preview execution against the advertised capability', () => {
    expect(isStreamPreviewExecutionReady({ kind: 'stream.start' }, [{ id: 'stream.start', name: 'start', executionReady: true }])).toBe(true)
    expect(isStreamPreviewExecutionReady({ kind: 'stream.start' }, [{ id: 'stream.start', name: 'start', executionReady: false }])).toBe(false)
  })

  it('projects subscription states into translated labels', () => {
    expect(getStreamSubscriptionStatusLabel({ status: 'planned', desired: ['channel.follow'] }, translate)).toContain('"count":1')
    expect(getStreamSubscriptionStatusLabel({ status: 'revoked' }, translate)).toBe('tools.stream.subscriptionRevoked')
  })
})
