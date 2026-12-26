import { describe, expect, it } from 'vitest'
import { buildObsConfigPayload, buildStreamModerationPayload, buildTwitchClearConfigPayload, buildTwitchConfigPayload, countModerationTerms, parseModerationTerms } from './streamConfig'

describe('stream config helpers', () => {
  it('trims and omits empty Twitch fields', () => {
    expect(buildTwitchConfigPayload({ clientId: ' abc ', token: '   ', numeric: 42, empty: null })).toEqual({
      clientId: ' abc ',
      numeric: '42',
    })
  })

  it('builds the complete Twitch clear payload', () => {
    expect(buildTwitchClearConfigPayload()).toEqual({
      clearClientId: true,
      clearEventsubSecret: true,
      clearEventsubToken: true,
      clearChatToken: true,
      clearBroadcasterId: true,
      clearSenderId: true,
      clearModeratorId: true,
      clearChannel: true,
      clearUsername: true,
      clearEventsubCallbackUrl: true,
      clearSubscriptionProvider: true,
    })
  })

  it('normalizes OBS payload fields without leaking empty passwords', () => {
    expect(buildObsConfigPayload({ endpoint: ' ws://localhost:4455 ', password: 'secret', allowRemote: false })).toEqual({
      endpoint: 'ws://localhost:4455',
      password: 'secret',
      allowRemote: false,
    })
    expect(buildObsConfigPayload({ endpoint: '', password: '   ', clearPassword: true })).toEqual({
      endpoint: '',
      password: '   ',
      clearPassword: true,
    })
  })

  it('parses moderation terms consistently for display and save', () => {
    expect(parseModerationTerms(' spam,  ,spoof,spam ')).toEqual(['spam', 'spoof', 'spam'])
    expect(countModerationTerms(' spam,  ,spoof,spam ')).toBe(3)
    expect(buildStreamModerationPayload({ enabled: true, terms: ' spam, spoof ', slowModeSeconds: 5, maxMessagesPerMinute: 30 })).toEqual({
      enabled: true,
      blockedTerms: ['spam', 'spoof'],
      slowModeSeconds: 5,
      maxMessagesPerMinute: 30,
    })
  })
})
