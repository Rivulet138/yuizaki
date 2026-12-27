import { isCompanionEventEnvelope, type CompanionEventEnvelope } from '../../shared/companion-event'
import { companionJobToAgentStep } from '@/app/runtime/companionJobProjection'
import { readString } from './chatStoreEventPayload'
import { mergeAgentStep, normalizeActionEnvelope, readTraceMetadata, type TraceMetadata } from './chatStoreProjection'
import type { ChatStoreState } from './chatStore'
import type { createChatSessionRuntime } from './chatStoreSession'

export const createChatToolProjection = (
  state: ChatStoreState,
  { findRequest, ensureSessionRuntime, resolveEventRuntime, eventMatchesRuntime }: ReturnType<typeof createChatSessionRuntime>,
) => {
  const pendingMessageTraces = new Map<string, TraceMetadata>()

  const attachCompanionJobEvent = (event: CompanionEventEnvelope) => {
    const request = findRequest(event.requestId)
    if (!request) return
    if (event.workspaceId !== request.workspaceId || event.sessionId !== request.sessionId || event.turnId !== request.turnId) return
    if (event.interruptionEpoch !== request.interruptionEpoch) return
    if (event.conversationId !== undefined && event.conversationId !== request.conversationId) return
    if (event.operationId !== undefined && event.operationId !== request.operationId) return
    if (event.stepIndex !== undefined && event.stepIndex !== request.stepIndex) return
    const step = companionJobToAgentStep(event)
    const existing = pendingMessageTraces.get(event.requestId) || {}
    const assistant = state.messages.find((message) => message.role === 'assistant' && message.request_id === event.requestId)
    if (assistant) {
      assistant.agentSteps = mergeAgentStep(assistant.agentSteps, step)
      if (event.sessionId !== state.currentSessionId) ensureSessionRuntime(event.sessionId, event.workspaceId).unread = true
      return
    }
    pendingMessageTraces.set(event.requestId, {
      ...existing,
      agentSteps: mergeAgentStep(existing.agentSteps, step),
    })
  }

  const handleCompanionJob = (event: Event) => {
      const detail = (event as CustomEvent<CompanionEventEnvelope>).detail
      if (!isCompanionEventEnvelope(detail)) return
      attachCompanionJobEvent(detail)
  }

  const handleAgentResult = (data: unknown) => {
    const runtime = resolveEventRuntime(data)
    if (!runtime || !eventMatchesRuntime(data, runtime, { allowCompleted: true })) return
    if (runtime.sessionId !== state.currentSessionId) return
    const envelope = normalizeActionEnvelope(data)
    const requestId = readString(data, 'request_id').trim()
    const traces = readTraceMetadata(data)
    if (traces) {
      const assistant = requestId
        ? state.messages.find((message) => message.role === 'assistant' && message.request_id === requestId)
        : state.messages.length && state.messages[state.messages.length - 1].role === 'assistant'
          ? state.messages[state.messages.length - 1]
          : undefined
      if (assistant) {
        const existingSteps = assistant.agentSteps || []
        const { agentSteps, ...otherTraces } = traces
        Object.assign(assistant, otherTraces)
        if (agentSteps?.length) {
          assistant.agentSteps = agentSteps.reduce(
            (steps, step) => mergeAgentStep(steps, step),
            existingSteps,
          )
        }
      }
      else if (requestId) pendingMessageTraces.set(requestId, { ...(pendingMessageTraces.get(requestId) || {}), ...traces })
    }
    state.lastAgentEnvelope = envelope
    if (envelope) {
      state.agentEnvelopeTimeline.unshift({
        received_at: new Date().toISOString(),
        ...envelope,
      })
      state.agentEnvelopeTimeline = state.agentEnvelopeTimeline.slice(0, 10)
    }
    window.dispatchEvent(
      new CustomEvent('pet:agent-result', {
        detail: envelope,
      }),
    )
  }

  const takeMessageTraces = (requestId: string) => {
    const traces = pendingMessageTraces.get(requestId)
    pendingMessageTraces.delete(requestId)
    return traces
  }

  return {
    handleCompanionJob,
    handleAgentResult,
    takeMessageTraces,
    clearPendingTraces: () => pendingMessageTraces.clear(),
  }
}
