export interface RealtimeAgentResponse {
  choices?: Array<{ message?: { content?: unknown } }>
  pet_control?: unknown
  action_envelope?: unknown
}

type RealtimeAgentIntent = 'tool' | 'memory' | 'vision' | 'task' | 'deep_answer'

interface RealtimeAgentToolArguments {
  request: string
  intent: RealtimeAgentIntent
}

export const REALTIME_AGENT_TOOL_NAME = 'delegate_to_agent'
const REALTIME_AGENT_INTENTS = new Set<RealtimeAgentIntent>([
  'tool',
  'memory',
  'vision',
  'task',
  'deep_answer',
])

const readString = (value: unknown): string => typeof value === 'string' ? value : ''

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const parseAgentToolArguments = (value: unknown, fallbackRequest: string): RealtimeAgentToolArguments => {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value
  if (!isRecord(parsed)) throw new Error('Agent delegation arguments must be an object')
  const request = readString(parsed.request).trim() || fallbackRequest.trim()
  const intent = readString(parsed.intent) as RealtimeAgentIntent
  if (!request || request.length > 12_000) throw new Error('Agent delegation request is invalid')
  if (!REALTIME_AGENT_INTENTS.has(intent)) throw new Error('Agent delegation intent is invalid')
  return { request, intent }
}
