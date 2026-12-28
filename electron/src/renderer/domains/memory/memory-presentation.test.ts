import { describe, expect, it } from 'vitest'
import { memoryContentLabel, memoryDocTitle, memoryStateLabel, systemMemorySummary } from './memory-presentation'

const snapshot = '結崎 Default Companion 产生了一次关系事件: kind=state_snapshot, mood=tired, affinity=1.000, energy=0.200'

describe('memory presentation', () => {
  it('shows automatic relationship records as readable text without changing the record', () => {
    const doc = { text: snapshot, type: 'event', metadata: { event_type: 'relationship_state' } }
    expect(memoryDocTitle(doc)).toBe('桌宠状态记录')
    expect(memoryContentLabel(doc)).toBe('桌宠记录了当时的状态：有些累。')
    expect(doc.text).toBe(snapshot)
  })

  it('does not rewrite ordinary text, including a quoted technical example', () => {
    const doc = { text: snapshot, type: 'event', metadata: { source: 'manual' } }
    expect(systemMemorySummary(doc)).toBeNull()
    expect(memoryContentLabel(doc)).toBe(snapshot)
  })

  it('does not claim that an unknown state is available for chat or show raw codes', () => {
    expect(memoryStateLabel('new_state')).toBe('状态未确认')
    expect(memoryDocTitle({ type: 'new_type', text: '' })).toBe('记忆')
  })
})
