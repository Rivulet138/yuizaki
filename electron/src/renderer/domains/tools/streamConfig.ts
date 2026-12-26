export type TwitchConfigDraftValues = Record<string, unknown>

const TWITCH_CONFIG_CLEAR_FIELDS = [
  'ClientId',
  'EventsubSecret',
  'EventsubToken',
  'ChatToken',
  'BroadcasterId',
  'SenderId',
  'ModeratorId',
  'Channel',
  'Username',
  'EventsubCallbackUrl',
  'SubscriptionProvider',
] as const

export const buildTwitchConfigPayload = (values: TwitchConfigDraftValues): Record<string, string> => Object.fromEntries(
  Object.entries(values)
    .map(([key, value]) => [key, String(value ?? '')] as const)
    .filter(([, value]) => value.trim()),
)

export const buildTwitchClearConfigPayload = (): Record<string, true> => Object.fromEntries(
  TWITCH_CONFIG_CLEAR_FIELDS.map((field) => [`clear${field}`, true]),
) as Record<string, true>

export const buildObsConfigPayload = (values: {
  endpoint: unknown
  password?: unknown
  allowRemote?: unknown
  clearPassword?: unknown
}): { endpoint: string; password?: string; allowRemote?: boolean; clearPassword?: boolean } => {
  const payload: { endpoint: string; password?: string; allowRemote?: boolean; clearPassword?: boolean } = {
    endpoint: String(values.endpoint ?? '').trim(),
  }
  const password = String(values.password ?? '')
  if (password) payload.password = password
  if (typeof values.allowRemote === 'boolean') payload.allowRemote = values.allowRemote
  if (values.clearPassword === true) payload.clearPassword = true
  return payload
}

export const parseModerationTerms = (value: unknown): string[] => String(value ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean)

export const buildStreamModerationPayload = (values: {
  enabled: boolean
  terms: unknown
  slowModeSeconds: number
  maxMessagesPerMinute: number
}) => ({
  enabled: values.enabled,
  blockedTerms: parseModerationTerms(values.terms),
  slowModeSeconds: values.slowModeSeconds,
  maxMessagesPerMinute: values.maxMessagesPerMinute,
})

export const countModerationTerms = (value: unknown): number => parseModerationTerms(value).length
