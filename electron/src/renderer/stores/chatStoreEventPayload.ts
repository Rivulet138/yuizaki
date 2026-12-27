import type { GenerationEnvelope } from '../../shared/agent'

export type UnknownRecord = Record<string, unknown>
type RuntimeGenerationEnvelope = GenerationEnvelope & Required<Pick<
  GenerationEnvelope, 'requestId' | 'generationId' | 'turnId' | 'interruptionEpoch'
>>

export const isRecord = (value: unknown): value is UnknownRecord => typeof value === 'object' && value !== null && !Array.isArray(value)

export const readString = (value: unknown, key: string): string => {
  if (!isRecord(value)) return ''
  const field = value[key]
  return typeof field === 'string' ? field : ''
}

export const readNumber = (value: unknown, key: string): number | undefined => {
  if (!isRecord(value)) return undefined
  const field = value[key]
  if (typeof field === 'number' && Number.isFinite(field)) return field
  if (typeof field === 'string' && field.trim()) {
    const parsed = Number(field)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

export const readGenerationEnvelope = (value: unknown): RuntimeGenerationEnvelope | null => {
  const requestId = readString(value, 'request_id').trim()
  const generationId = readString(value, 'generation_id').trim()
  const turnId = readString(value, 'turn_id').trim()
  const interruptionEpoch = readNumber(value, 'interruption_epoch')
  const version = readNumber(value, 'envelope_version') ?? readNumber(value, 'version')
  if (!requestId || !generationId || !turnId || interruptionEpoch === undefined || version !== 1) return null
  const conversationId = readString(value, 'conversation_id') || readString(value, 'conversationId')
  const operationId = readString(value, 'operation_id') || readString(value, 'operationId')
  const stepIndex = readNumber(value, 'step_index') ?? readNumber(value, 'stepIndex')
  return {
    version: 1, requestId, generationId, turnId, interruptionEpoch,
    ...(conversationId ? { conversationId } : {}),
    ...(operationId ? { operationId } : {}),
    ...(stepIndex !== undefined ? { stepIndex } : {}),
  }
}

export const readMessageId = (value: unknown, key: string): number | string | undefined => {
  if (!isRecord(value)) return undefined
  const field = value[key]
  if (typeof field === 'number' && Number.isFinite(field)) return field
  if (typeof field === 'string' && field.trim()) return field
  return undefined
}
