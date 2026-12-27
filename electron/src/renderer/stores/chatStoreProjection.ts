import type { ActionEnvelope, CharacterAction } from '../../shared/agent'
import type { ChatAgentStep, ChatMemorySource, ChatMessage } from '../../shared/types'
import { t } from '@/i18n'

export type ChatHistoryRecord = {
  id?: number | string | null
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp?: string | null
  request_id?: string | null
  tool_trace?: unknown[] | null
  memory_trace?: unknown[] | null
  agentSteps?: ChatAgentStep[] | null
  memorySources?: ChatMemorySource[] | null
}
export type TraceMetadata = {
  tool_trace?: unknown[]
  memory_trace?: unknown[]
  agentSteps?: ChatAgentStep[]
  memorySources?: ChatMemorySource[]
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const readNumber = (value: unknown, key: string): number | undefined => {
  if (!isRecord(value)) return undefined
  const field = value[key]
  if (typeof field === 'number' && Number.isFinite(field)) return field
  if (typeof field === 'string' && field.trim()) {
    const parsed = Number(field)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

export const normalizeActionEnvelope = (value: unknown): ActionEnvelope | null => {
  if (!isRecord(value)) return null
  const version = typeof value.version === 'number' ? value.version : 1
  const schema_version = typeof value.schema_version === 'string' ? value.schema_version : undefined
  const request_id = typeof value.request_id === 'string' ? value.request_id : ''
  const source = typeof value.source === 'string' ? value.source : ''
  const reply = typeof value.reply === 'string' ? value.reply : ''
  const actions = Array.isArray(value.actions)
    ? value.actions
        .filter(isRecord)
        .flatMap((action): CharacterAction[] => {
          const type = action.type === undefined ? 'reply' : action.type
          if (type !== 'reply' && type !== 'pet_control' && type !== 'tool_trace') return []
          return [{
            type,
            content: typeof action.content === 'string' ? action.content : undefined,
            payload: action.payload,
            schema_version: typeof action.schema_version === 'string' ? action.schema_version : undefined,
            source: typeof action.source === 'string' ? action.source : undefined,
          }]
        })
    : []

  return { version, schema_version, request_id, source, reply, actions }
}

const normalizeAgentSteps = (items: unknown[]): ChatAgentStep[] => items.flatMap((item, index) => {
  if (!isRecord(item)) return []
  const id = String(item.id ?? item.step_id ?? `step-${index + 1}`).trim()
  const tool = String(item.tool ?? '').trim()
  const title = String(item.title || item.description || tool || t('chatStore.stepFallback', { index: index + 1 })).trim()
  if (!title) return []
  const success = typeof item.success === 'boolean' ? item.success : undefined
  const status = String(item.status ?? (success === false ? 'failed' : success === true ? 'completed' : 'recorded')).trim()
  const error = String(item.error ?? '').trim()
  const resultSummary = String(item.resultSummary ?? item.result_summary ?? '').trim().slice(0, 360)
  const durationMs = readNumber(item, 'durationMs') ?? readNumber(item, 'duration_ms')
  const artifactCount = readNumber(item, 'artifactCount') ?? readNumber(item, 'artifact_count')
  const jobId = String(item.jobId ?? item.job_id ?? '').trim()
  const runId = String(item.runId ?? item.run_id ?? '').trim()
  return [{
    id,
    title,
    status,
    ...(tool ? { tool } : {}),
    ...(error ? { error } : {}),
    ...(jobId ? { jobId } : {}),
    ...(runId ? { runId } : {}),
    ...(resultSummary ? { resultSummary } : {}),
    ...(durationMs !== undefined && durationMs >= 0 ? { durationMs: Math.round(durationMs) } : {}),
    ...(artifactCount !== undefined && artifactCount >= 0 ? { artifactCount: Math.round(artifactCount) } : {}),
  }]
})

export const mergeAgentStep = (target: ChatAgentStep[] | null | undefined, next: ChatAgentStep) => {
  const steps = target ? [...target] : []
  const index = steps.findIndex((step) => (next.jobId && step.jobId === next.jobId) || step.id === next.id)
  if (index < 0) steps.push(next)
  else steps[index] = { ...steps[index], ...next }
  return steps
}

const normalizeMemorySources = (items: unknown[]): ChatMemorySource[] => items.flatMap((item) => {
  if (!isRecord(item)) return []
  const doc = isRecord(item.doc) ? item.doc : item
  const metadata = isRecord(doc.metadata) ? doc.metadata : {}
  const id = String(doc.id ?? item.document_id ?? '').trim()
  const text = String(doc.text ?? doc.content ?? '').trim()
  if (!id || !text) return []
  const layer = String(doc.layer ?? metadata.layer ?? '').trim()
  const source = String(doc.source ?? metadata.source ?? '').trim()
  const score = typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : undefined
  const rawConfidence = doc.confidence ?? metadata.confidence
  const confidence = typeof rawConfidence === 'number' && Number.isFinite(rawConfidence)
    ? Math.max(0, Math.min(1, rawConfidence))
    : undefined
  const traceId = String(
    doc.trace_id ?? doc.traceId ?? metadata.trace_id ?? metadata.traceId ?? item.trace_id ?? '',
  ).trim()
  const eventId = String(doc.event_id ?? doc.eventId ?? metadata.event_id ?? metadata.eventId ?? item.event_id ?? '').trim()
  const sessionId = String(doc.session_id ?? doc.sessionId ?? metadata.session_id ?? metadata.sessionId ?? item.session_id ?? '').trim()
  const modelVersion = String(doc.model_version ?? doc.modelVersion ?? metadata.model_version ?? metadata.modelVersion ?? item.model_version ?? '').trim()
  const correctionStateRaw = String(doc.correction_state ?? doc.correctionState ?? metadata.correction_state ?? '').trim()
  const correctionState = correctionStateRaw === 'corrected' || correctionStateRaw === 'forgotten' ? correctionStateRaw : undefined
  return [{
    id,
    text,
    ...(layer ? { layer } : {}),
    ...(source ? { source } : {}),
    ...(score !== undefined ? { score } : {}),
    ...(confidence !== undefined ? { confidence } : {}),
    ...(traceId ? { traceId } : {}),
    ...(eventId ? { eventId } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(modelVersion ? { modelVersion } : {}),
    ...(correctionState ? { correctionState } : {}),
  }]
})

export const readTraceMetadata = (data: unknown) => {
  if (!isRecord(data)) return null
  const actions = Array.isArray(data.actions) ? data.actions.filter(isRecord) : []
  const tool = Array.isArray(data.tool_trace) ? data.tool_trace : actions.flatMap((a) => a.type === 'tool_trace' && Array.isArray(a.payload) ? a.payload : [])
  const memory = Array.isArray(data.memory_trace) ? data.memory_trace : actions.flatMap((a) => a.type === 'memory_trace' && Array.isArray(a.payload) ? a.payload : [])
  if (!tool.length && !memory.length) return null
  const visibleToolSteps = tool.flatMap((item) => {
    if (!isRecord(item)) return []
    return Array.isArray(item.step_results) ? item.step_results : [item]
  })
  const agentSteps = normalizeAgentSteps(visibleToolSteps)
  const memorySources = normalizeMemorySources(memory)
  return {
    ...(tool.length ? { tool_trace: tool } : {}),
    ...(agentSteps.length ? { agentSteps } : {}),
    ...(memory.length ? { memory_trace: memory } : {}),
    ...(memorySources.length ? { memorySources } : {}),
  }
}

export const projectHistoryMessages = (history: ChatHistoryRecord[] | null | undefined): ChatMessage[] => (
  Array.isArray(history)
    ? history.map((message) => ({
        id: message.id ?? undefined,
        role: message.role,
        content: message.content,
        timestamp: message.timestamp || null,
        ...(message.request_id ? { request_id: message.request_id } : {}),
        ...(message.tool_trace ? { tool_trace: message.tool_trace } : {}),
        ...(message.memory_trace ? { memory_trace: message.memory_trace } : {}),
        ...(message.agentSteps ? { agentSteps: message.agentSteps } : {}),
        ...(message.memorySources ? { memorySources: message.memorySources } : {}),
      }))
    : []
)
