import { API_ORIGIN, requestJson } from '@/api/clients/http-client'
import type { CompanionJobStatus } from '@/../shared/companion-event'
import type { PetControlContextPayload } from '@/../shared/types'
import { parseAgentToolArguments, type RealtimeAgentResponse } from './realtime-agent-protocol'
import type { PendingRealtimeAgentJob, RealtimeVoiceEventMap } from './realtime-voice-contract'
import { readString } from './realtime-voice-transport'

interface RealtimeAgentDelegationContext {
  operationEpoch: number
  workspaceId: string
  sessionId: string
  currentTurnId: string
  currentGenerationId: string
  currentInterruptionEpoch: number
  currentTurnCancelled: boolean
  inputTranscript: string
  agentModel: string
  agentMcpEnabled: boolean
  agentWebSearchEnabled: boolean
  petControlContext: PetControlContextPayload | null
}

interface RealtimeAgentDelegationCallbacks {
  context: () => RealtimeAgentDelegationContext
  isConnected: () => boolean
  nextSequence: () => number
  emit: <K extends 'agent-result' | 'companion-event'>(event: K, payload: RealtimeVoiceEventMap[K]) => void
  sendEvent: (payload: Record<string, unknown>) => void
  setActionEnvelope: (value: unknown) => void
  clearAssistantTranscript: () => void
  requestFollowupResponse: () => void
}

const REALTIME_AGENT_TIMEOUT_MS = 120_000

export class RealtimeAgentDelegation {
  private readonly pendingAgentJobs = new Map<string, PendingRealtimeAgentJob>()

  constructor(private readonly callbacks: RealtimeAgentDelegationCallbacks) {}

  async delegateAgentCalls(calls: Array<{ callId: string; arguments: unknown }>): Promise<void> {
    const epoch = this.callbacks.context().operationEpoch
    let submitted = false
    for (const call of calls) {
      if (epoch !== this.callbacks.context().operationEpoch || this.callbacks.context().currentTurnCancelled) break
      submitted = await this.delegateToAgent(call.callId, call.arguments) || submitted
    }
    if (submitted && epoch === this.callbacks.context().operationEpoch && !this.callbacks.context().currentTurnCancelled && this.callbacks.isConnected()) {
      this.callbacks.requestFollowupResponse()
    }
  }

  private async delegateToAgent(callId: string, rawArguments: unknown): Promise<boolean> {
    const context = this.callbacks.context()
    const epoch = context.operationEpoch
    const generationId = context.currentGenerationId
    const workspaceId = context.workspaceId
    const sessionId = context.sessionId
    const controller = new AbortController()
    const job: PendingRealtimeAgentJob = {
      controller,
      turnId: this.callbacks.context().currentTurnId,
      jobId: `realtime-agent:${callId}`,
      requestId: `realtime_${callId}`,
      workspaceId,
      sessionId,
      interruptionEpoch: this.callbacks.context().currentInterruptionEpoch,
      revision: 0,
    }
    this.pendingAgentJobs.set(callId, job)
    this.emitAgentJob(job, 'created')
    try {
      const args = parseAgentToolArguments(rawArguments, this.callbacks.context().inputTranscript)
      if (!this.callbacks.context().agentModel) throw new Error('The main Agent model is not configured')
      const result = await requestJson<RealtimeAgentResponse>(`${API_ORIGIN}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        timeoutMs: REALTIME_AGENT_TIMEOUT_MS,
        signal: controller.signal,
        body: JSON.stringify({
          model: this.callbacks.context().agentModel,
          messages: [{ role: 'user', content: args.request }],
          session_id: sessionId,
          workspace_id: workspaceId,
          request_id: job.requestId,
          stream: false,
          max_tokens: 4096,
          mcp_enabled: this.callbacks.context().agentMcpEnabled,
          web_search_enabled: this.callbacks.context().agentWebSearchEnabled,
          pet_control_context: this.callbacks.context().petControlContext,
          autonomy_mode: 'companion',
        }),
      })
      if (!this.canCommitToolResult(epoch, generationId, job, controller)) return false
      const reply = readString(result.choices?.[0]?.message?.content).trim()
      if (!reply) throw new Error('The Agent returned an empty response')
      this.callbacks.setActionEnvelope(result.action_envelope)
      this.callbacks.emit('agent-result', {
        callId,
        turnId: job.turnId,
        generationId,
        requestId: job.requestId,
        sequence: this.callbacks.nextSequence(),
        envelopeVersion: 1,
        workspaceId,
        sessionId,
        interruptionEpoch: job.interruptionEpoch,
        reply,
        ...(result.pet_control !== undefined ? { petControl: result.pet_control } : {}),
        ...(result.action_envelope !== undefined ? { actionEnvelope: result.action_envelope } : {}),
      })
      this.emitAgentJob(job, 'completed', { intent: args.intent })
      this.submitToolOutput(callId, {
        ok: true,
        intent: args.intent,
        reply,
      })
      return true
    } catch (error) {
      if (!this.canCommitToolResult(epoch, generationId, job, controller)) return false
      const message = error instanceof Error ? error.message : 'Agent delegation failed'
      this.emitAgentJob(job, 'failed', { error: message })
      this.submitToolOutput(callId, {
        ok: false,
        error: message,
      })
      return true
    } finally {
      if (this.pendingAgentJobs.get(callId)?.controller === controller) {
        this.pendingAgentJobs.delete(callId)
      }
    }
  }

  private canCommitToolResult(
    epoch: number,
    generationId: string,
    job: PendingRealtimeAgentJob,
    controller: AbortController,
  ): boolean {
    return !controller.signal.aborted
      && epoch === this.callbacks.context().operationEpoch
      && generationId === this.callbacks.context().currentGenerationId
      && job.workspaceId === this.callbacks.context().workspaceId
      && job.sessionId === this.callbacks.context().sessionId
      && job.turnId === this.callbacks.context().currentTurnId
      && job.interruptionEpoch === this.callbacks.context().currentInterruptionEpoch
      && !this.callbacks.context().currentTurnCancelled
      && this.callbacks.isConnected()
  }

  private submitToolOutput(callId: string, result: unknown): void {
    this.callbacks.clearAssistantTranscript()
    this.callbacks.sendEvent({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(result),
      },
    })
  }

  private emitAgentJob(
    job: PendingRealtimeAgentJob,
    status: CompanionJobStatus,
    data?: Record<string, unknown>,
  ): void {
    const eventType = {
      created: 'AgentJobCreated',
      running: 'AgentJobRunning',
      progress: 'AgentJobProgress',
      completed: 'AgentJobCompleted',
      failed: 'AgentJobFailed',
      cancelled: 'AgentJobCancelled',
      interrupted: 'AgentJobInterrupted',
      unknown_effect: 'AgentJobUnknownEffect',
    } as const
    job.revision += 1
    this.callbacks.emit('companion-event', {
      version: 1,
      type: eventType[status],
      workspaceId: job.workspaceId,
      sessionId: job.sessionId,
      turnId: job.turnId,
      jobId: job.jobId,
      requestId: job.requestId,
      revision: job.revision,
      interruptionEpoch: job.interruptionEpoch,
      source: 'voice',
      timestamp: Date.now(),
      status,
      ...(data ? { data } : {}),
    })
  }

  abortPendingToolCalls(): void {
    for (const job of this.pendingAgentJobs.values()) {
      this.emitAgentJob(job, 'cancelled')
      job.controller.abort()
    }
    this.pendingAgentJobs.clear()
  }

}
