import type { StreamLocalEvent, StreamReplyDraft } from '../../../shared/capability'

type StreamMessageParams = Record<string, string | number | boolean | null | undefined>
type StreamTranslator = (key: string, params?: StreamMessageParams) => string

export type StreamPresentation = ReturnType<typeof createStreamPresentation>

export const createStreamPresentation = (translate: StreamTranslator) => ({
  streamActionLabel(action: unknown): string {
    const labels: Record<string, string> = {
      'stream.chat_send': translate('tools.stream.actionChatSend'),
      'stream.profile_switch': translate('tools.stream.actionProfileSwitch'),
      'stream.scene_switch': translate('tools.stream.actionSceneSwitch'),
      'stream.start': translate('tools.stream.actionStart'),
      'stream.stop': translate('tools.stream.actionStop'),
    }
    const value = typeof action === 'string' ? action : ''
    return labels[value] || value || translate('tools.stream.actionFallback')
  },

  streamDraftDeliveryLabel(draft: StreamReplyDraft): string {
    if (draft.sendStatus === 'known_success' || draft.sent) return translate('tools.stream.deliveryConfirmed')
    if (draft.sendStatus === 'unknown_effect') return translate('tools.stream.deliveryUnknown')
    if (draft.sendStatus === 'failed') return translate('tools.stream.deliveryFailed')
    return draft.status === 'generated'
      ? translate('tools.stream.deliveryDraftOnly')
      : translate('tools.stream.deliveryGenerateFailed')
  },

  formatStreamEventTime(value: number | string | null | undefined): string {
    if (value == null || value === '') return translate('tools.time.unknown')
    const date = new Date(typeof value === 'number' ? value : String(value))
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleTimeString()
  },

  formatStreamActionStatus(status: string | undefined): string {
    const labels: Record<string, string> = {
      sending: translate('tools.stream.statusSending'),
      known_success: translate('tools.stream.statusKnownSuccess'),
      unknown_effect: translate('tools.stream.statusUnknownEffect'),
      failed: translate('tools.stream.statusFailed'),
    }
    return labels[status || ''] || status || translate('tools.stream.statusUnknown')
  },

  streamEventKindLabel(kind: string | undefined): string {
    const labels: Record<string, string> = {
      'channel.chat.message': translate('tools.stream.subscriptionChatMessage'),
      'channel.follow': translate('tools.stream.eventKindFollow'),
      'channel.subscribe': translate('tools.stream.eventKindSubscribe'),
      'channel.cheer': translate('tools.stream.eventKindCheer'),
      'channel.raid': 'Raid',
      'stream.online': translate('tools.stream.eventKindOnline'),
      'stream.offline': translate('tools.stream.eventKindOffline'),
    }
    return labels[kind || ''] || kind || translate('tools.stream.eventKindFallback')
  },

  streamRiskLabel(risk: string | undefined): string {
    const labels: Record<string, string> = {
      safe: translate('tools.risk.safe'),
      low: translate('tools.risk.low'),
      medium: translate('tools.risk.medium'),
      high: translate('tools.risk.high'),
      critical: translate('tools.risk.critical'),
    }
    return labels[risk || ''] || risk || translate('tools.risk.undeclared')
  },

  streamEventId(event: StreamLocalEvent): string {
    return String(event.eventId || event.id || '').trim()
  },
})

export const streamStatusTagType = (state: string | undefined): 'success' | 'primary' | 'danger' | 'info' => {
  if (state === 'live' || state === 'ready') return 'success'
  if (state === 'preview') return 'primary'
  if (state === 'error') return 'danger'
  return 'info'
}

export const streamStateLabel = (state: string | undefined, translate: StreamTranslator): string => {
  const labels: Record<string, string> = {
    disconnected: translate('tools.stream.stateDisconnected'),
    ready: translate('tools.stream.stateReady'),
    preview: translate('tools.stream.statePreview'),
    live: translate('tools.stream.stateLive'),
    ending: translate('tools.stream.stateEnding'),
    ended: translate('tools.stream.stateEnded'),
    error: translate('tools.stream.stateError'),
  }
  return labels[state || 'disconnected'] || state || 'disconnected'
}
