import { describe, expect, it } from 'vitest'
import { RealtimeServerIdentityState } from './realtime-server-identity-state'

const scope = {
  generationId: 'generation',
  turnId: 'turn',
  requestId: 'request',
  interruptionEpoch: 2,
}

const metadata = {
  envelope_version: 1,
  generation_id: scope.generationId,
  turn_id: scope.turnId,
  request_id: scope.requestId,
  interruption_epoch: scope.interruptionEpoch,
}

describe('RealtimeServerIdentityState', () => {
  it('adopts the first scoped event and preserves unscoped event compatibility', () => {
    const state = new RealtimeServerIdentityState()
    expect(state.matchesCurrentResponse({})).toBe(true)
    expect(state.matchesCurrentInputItem({})).toBe(true)
    expect(state.matchesCurrentResponse({ response_id: ' response ' })).toBe(true)
    expect(state.matchesCurrentInputItem({ item_id: ' item ' })).toBe(true)
    expect(state.matchesCurrentResponse({ response_id: 'other' })).toBe(false)
    expect(state.matchesCurrentInputItem({ item_id: 'other' })).toBe(false)
    expect(state.matchesCurrentResponse({})).toBe(true)
    expect(state.matchesCurrentInputItem({})).toBe(true)
    expect(state.matchesCurrentResponse({ response_id: 'response' })).toBe(true)
    expect(state.matchesCurrentInputItem({ item_id: 'item' })).toBe(true)
  })

  it('prefers response_id and falls back to the nested response id', () => {
    const state = new RealtimeServerIdentityState()
    expect(state.matchesCurrentResponse({ response_id: ' ', response: { id: 'nested' } })).toBe(true)
    expect(state.matchesCurrentResponse({ response_id: 'nested', response: { id: 'other' } })).toBe(true)
    expect(state.matchesCurrentResponse({ response_id: 'other', response: { id: 'nested' } })).toBe(false)
  })

  it('accepts matching response metadata with existing numeric and string normalization', () => {
    const state = new RealtimeServerIdentityState()
    expect(state.acceptCreatedResponse({
      id: ' response ',
      metadata: {
        envelope_version: '1',
        generation_id: ' generation ',
        turn_id: ' turn ',
        request_id: ' request ',
        interruption_epoch: '2',
      },
    }, scope, false)).toBe(true)
    expect(state.matchesCurrentResponse({ response_id: 'other' })).toBe(false)
    expect(state.matchesCurrentResponse({ response_id: 'response' })).toBe(true)
  })

  for (const [field, value] of Object.entries({
    envelope_version: 2,
    generation_id: 'old',
    turn_id: 'old',
    request_id: 'old',
    interruption_epoch: 1,
  })) {
    it(`retires responses with mismatched ${field}`, () => {
      const state = new RealtimeServerIdentityState()
      expect(state.acceptCreatedResponse({ id: 'old', metadata: { ...metadata, [field]: value } }, scope, false)).toBe(false)
      expect(state.acceptCreatedResponse({ id: 'old', metadata }, scope, true)).toBe(false)
      expect(state.matchesCurrentResponse({ response_id: 'old' })).toBe(false)
      expect(state.acceptCreatedResponse({ id: 'current', metadata }, scope, false)).toBe(true)
    })
  }

  it('rejects non-finite interruption epochs', () => {
    const state = new RealtimeServerIdentityState()
    for (const epoch of [Number.NaN, Number.POSITIVE_INFINITY, 'invalid']) {
      expect(state.acceptCreatedResponse({ metadata: { ...metadata, interruption_epoch: epoch } }, scope, false)).toBe(false)
    }
  })

  it('allows missing metadata only in continuous mode and still rejects retired responses', () => {
    const state = new RealtimeServerIdentityState()
    for (const value of [undefined, null, [], 'response']) {
      expect(state.acceptCreatedResponse(value, scope, true)).toBe(false)
    }
    expect(state.acceptCreatedResponse({ id: 'push-to-talk' }, scope, false)).toBe(false)
    expect(state.acceptCreatedResponse({ id: 'continuous' }, scope, true)).toBe(true)
    state.retireCurrent()
    expect(state.acceptCreatedResponse({ id: 'continuous' }, scope, true)).toBe(false)
    expect(state.matchesCurrentResponse({ response_id: 'push-to-talk' })).toBe(false)
    expect(state.acceptCreatedResponse({ id: 'new', metadata: {} }, scope, true)).toBe(false)
    expect(state.acceptCreatedResponse({ id: 'newer', metadata }, scope, true)).toBe(true)
  })

  it('does not replace the current response with an empty created response id', () => {
    const state = new RealtimeServerIdentityState()
    state.matchesCurrentResponse({ response_id: 'current' })
    expect(state.acceptCreatedResponse({ metadata }, scope, false)).toBe(true)
    expect(state.matchesCurrentResponse({ response_id: 'other' })).toBe(false)
    expect(state.matchesCurrentResponse({ response_id: 'current' })).toBe(true)
  })

  it('retires current identities independently and adopts fresh identities', () => {
    const state = new RealtimeServerIdentityState()
    state.matchesCurrentResponse({ response_id: 'response' })
    state.setCurrentInputItem('item')
    state.retireCurrent()
    expect(state.matchesCurrentResponse({ response_id: 'response' })).toBe(false)
    expect(state.matchesCurrentInputItem({ item_id: 'item' })).toBe(false)
    expect(state.matchesCurrentResponse({ response_id: 'item' })).toBe(true)
    expect(state.matchesCurrentInputItem({ item_id: 'response' })).toBe(true)
    state.retireCurrent()
    expect(state.matchesCurrentResponse({ response_id: 'fresh' })).toBe(true)
    expect(state.matchesCurrentInputItem({ item_id: 'fresh' })).toBe(true)
  })

  it('allows acknowledged input items to replace the current item', () => {
    const state = new RealtimeServerIdentityState()
    state.setCurrentInputItem('first')
    state.setCurrentInputItem('second')
    expect(state.matchesCurrentInputItem({ item_id: 'first' })).toBe(false)
    expect(state.matchesCurrentInputItem({ item_id: 'second' })).toBe(true)
    state.retireInputItem('late')
    expect(state.isRetiredInputItem('late')).toBe(true)
    expect(state.matchesCurrentInputItem({ item_id: 'late' })).toBe(false)
  })

  it('keeps 64 retired ids per kind and does not refresh duplicate insertion order', () => {
    const state = new RealtimeServerIdentityState()
    for (let index = 0; index < 64; index += 1) {
      state.retireInputItem(`id-${index}`)
      expect(state.acceptCreatedResponse({ id: `id-${index}`, metadata: {} }, scope, false)).toBe(false)
    }
    state.retireInputItem('id-0')
    state.acceptCreatedResponse({ id: 'id-0', metadata: {} }, scope, false)
    state.retireInputItem('')
    state.acceptCreatedResponse({ id: '', metadata: {} }, scope, false)
    expect(state.isRetiredInputItem('id-0')).toBe(true)
    state.retireInputItem('id-64')
    expect(state.isRetiredInputItem('id-0')).toBe(false)
    expect(state.isRetiredInputItem('id-1')).toBe(true)
    expect(state.matchesCurrentResponse({ response_id: 'id-0' })).toBe(false)
    state.acceptCreatedResponse({ id: 'id-64', metadata: {} }, scope, false)
    expect(state.matchesCurrentResponse({ response_id: 'id-0' })).toBe(true)
    expect(state.matchesCurrentResponse({ response_id: 'id-1' })).toBe(false)
  })

  it('clears retired history for a new connection without replacing current identities', () => {
    const state = new RealtimeServerIdentityState()
    state.matchesCurrentResponse({ response_id: 'old' })
    state.setCurrentInputItem('old')
    state.retireCurrent()
    state.matchesCurrentResponse({ response_id: 'current' })
    state.setCurrentInputItem('current')
    state.clearRetired()
    expect(state.isRetiredInputItem('old')).toBe(false)
    expect(state.matchesCurrentResponse({ response_id: 'old' })).toBe(false)
    expect(state.matchesCurrentInputItem({ item_id: 'old' })).toBe(false)
    state.retireCurrent()
    expect(state.matchesCurrentResponse({ response_id: 'old' })).toBe(true)
    expect(state.matchesCurrentInputItem({ item_id: 'old' })).toBe(true)
  })
})
