import { describe, expect, it } from 'vitest'
import { isSkillSelected, pruneSelectedSkillIds, toggleSkillIds, toggleSkillSelection } from './skillSelection'

describe('skill selection helpers', () => {
  it('toggles only available individual skills', () => {
    const selected = new Set(['one'])
    expect(toggleSkillSelection(selected, new Set(['one', 'two']), 'two', true)).toEqual(new Set(['one', 'two']))
    expect(toggleSkillSelection(selected, new Set(['one']), 'missing', true)).toEqual(new Set(['one']))
    expect(isSkillSelected(selected, 'one')).toBe(true)
  })

  it('applies batch selection and prunes deleted ids', () => {
    const selected = toggleSkillIds(new Set(['one']), ['two', 'three'], true)
    expect(selected).toEqual(new Set(['one', 'two', 'three']))
    expect(pruneSelectedSkillIds(selected, new Set(['one', 'three']))).toEqual(new Set(['one', 'three']))
  })
})
