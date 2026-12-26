import { describe, expect, it } from 'vitest'
import { createStreamPresentation, streamStateLabel, streamStatusTagType } from './streamPresentation'

const translate = (key: string) => key

describe('stream presentation helpers', () => {
  const presentation = createStreamPresentation(translate)

  it('maps stream actions, risks and event kinds to translated labels', () => {
    expect(presentation.streamActionLabel('stream.chat_send')).toBe('tools.stream.actionChatSend')
    expect(presentation.streamRiskLabel('critical')).toBe('tools.risk.critical')
    expect(presentation.streamEventKindLabel('channel.follow')).toBe('tools.stream.eventKindFollow')
  })

  it('formats event times and keeps unknown values visible', () => {
    expect(presentation.formatStreamEventTime('not-a-date')).toBe('not-a-date')
    expect(presentation.formatStreamEventTime(null)).toBe('tools.time.unknown')
  })

  it('keeps status presentation deterministic', () => {
    expect(streamStatusTagType('live')).toBe('success')
    expect(streamStatusTagType('error')).toBe('danger')
    expect(streamStateLabel('ready', translate)).toBe('tools.stream.stateReady')
  })
})
