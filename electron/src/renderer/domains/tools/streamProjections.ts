import type {
  StreamCapabilityDescriptor,
  StreamPreview,
  StreamReplyDraft,
  StreamRuntimeSnapshot,
} from '../../../shared/capability'

type StreamMessageParams = Record<string, string | number | boolean | null | undefined>
type StreamTranslator = (key: string, params?: StreamMessageParams) => string
export type StreamSubscriptionPlan = NonNullable<
  NonNullable<NonNullable<StreamRuntimeSnapshot['platforms']>['twitch']>['subscriptionPlan']
>

export const indexStreamDrafts = (drafts: StreamReplyDraft[]): Map<string, StreamReplyDraft> => {
  const index = new Map<string, StreamReplyDraft>()
  for (const draft of drafts) {
    if (draft.eventId) index.set(draft.eventId, draft)
  }
  return index
}

export const isStreamPreviewExecutionReady = (
  preview: StreamPreview | null | undefined,
  capabilities: StreamCapabilityDescriptor[],
): boolean => {
  const action = preview?.action || preview?.kind
  if (!action) return false
  return capabilities.some(item => item.id === action && item.executionReady === true)
}

export const getStreamSubscriptionStatusLabel = (
  plan: StreamSubscriptionPlan | null | undefined,
  translate: StreamTranslator,
): string => {
  if (!plan) return translate('tools.state.notLoaded')
  if (plan.status === 'planned') return translate('tools.stream.subscriptionSaved', { count: plan.desired?.length || 0 })
  if (plan.status === 'revoked') return translate('tools.stream.subscriptionRevoked')
  if (plan.status === 'unconfigured') return translate('tools.stream.subscriptionMissingSecret')
  return translate('tools.state.notSelected')
}
