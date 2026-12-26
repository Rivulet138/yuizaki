import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { t } from '@/i18n'
import { getSocketClient, SocketEvents } from '@/net/socketClient'
import { isCompanionEventEnvelope, type CompanionEventEnvelope } from '@/../shared/companion-event'
import { canCancelCompanionJob, isTerminalCompanionJob, isToolCompanionJob } from '@/app/runtime/companionJobProjection'
import type { useSystemDomain } from './useSystemDomain'

type SystemDomain = ReturnType<typeof useSystemDomain>
type CancellationPhase = 'waitingAck' | 'waitingTerminal' | 'unknown' | 'offline' | 'rejected' | 'notActive' | 'cancelled' | 'completed' | 'failed' | 'unknownEffect'

export function useCompanionJobCancellation(options: {
  domain: SystemDomain
  jobs: Ref<CompanionEventEnvelope[]>
}) {
  const { domain, jobs } = options
  const cancellingJobIds = ref(new Set<string>())
  const toolCancellations = ref<Record<string, { job: CompanionEventEnvelope; phase: CancellationPhase }>>({})
  const cancellationTimers = new Map<string, ReturnType<typeof setTimeout>>()
  let cancellationPollTimer: ReturnType<typeof setTimeout> | null = null
  let cancellationPolling = false
  let disposed = false

  const addPending = (jobId: string) => { cancellingJobIds.value = new Set(cancellingJobIds.value).add(jobId) }
  const removePending = (jobId: string) => {
    const next = new Set(cancellingJobIds.value)
    next.delete(jobId)
    cancellingJobIds.value = next
  }
  const toolCancellationLabel = (jobId: string) => {
    const phase = toolCancellations.value[jobId]?.phase
    return phase ? t(`trace.cancel.${phase}`) : null
  }
  const finishCancellation = (jobId: string, phase: CancellationPhase) => {
    const pending = toolCancellations.value[jobId]
    if (!pending) return
    pending.phase = phase
    const timer = cancellationTimers.get(jobId)
    if (timer) clearTimeout(timer)
    cancellationTimers.delete(jobId)
    removePending(jobId)
  }
  const observeCancellationTerminal = (event: CompanionEventEnvelope) => {
    const pending = toolCancellations.value[event.jobId]
    if (!pending || !isTerminalCompanionJob(event.status)) return
    const original = pending.job
    if (event.requestId !== original.requestId || event.sessionId !== original.sessionId
      || event.workspaceId !== original.workspaceId || event.turnId !== original.turnId
      || event.runId !== original.runId || event.revision <= original.revision) return
    const phase = event.status === 'cancelled' || event.status === 'interrupted' ? 'cancelled'
      : event.status === 'completed' ? 'completed' : event.status === 'unknown_effect' ? 'unknownEffect' : 'failed'
    finishCancellation(event.jobId, phase)
  }
  const pollCancellationTerminals = async () => {
    cancellationPollTimer = null
    if (disposed || cancellationPolling || !cancellationTimers.size) return
    cancellationPolling = true
    try {
      await domain.loadCompanionRuntime()
      if (!disposed) jobs.value.forEach(observeCancellationTerminal)
    } finally {
      cancellationPolling = false
      if (!disposed && cancellationTimers.size) cancellationPollTimer = setTimeout(pollCancellationTerminals, 1000)
    }
  }
  const handleCancellationAck = (data: unknown) => {
    if (!data || typeof data !== 'object') return
    const ack = data as Record<string, unknown>
    for (const [jobId, pending] of Object.entries(toolCancellations.value)) {
      if (pending.phase !== 'waitingAck' || ack.request_id !== pending.job.requestId || ack.session_id !== pending.job.sessionId) continue
      if (ack.hit_active_tool === true || ack.hit_active_generation === true) pending.phase = 'waitingTerminal'
      else finishCancellation(jobId, 'notActive')
    }
  }
  const handleCancellationDisconnect = () => {
    for (const jobId of cancellationTimers.keys()) finishCancellation(jobId, 'unknown')
  }
  const handleCancellationJob = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail
    if (isCompanionEventEnvelope(detail)) observeCancellationTerminal(detail)
  }
  const cancelCompanionJob = async (job: CompanionEventEnvelope) => {
    if (!canCancelCompanionJob(job)) return
    addPending(job.jobId)
    try {
      if (isToolCompanionJob(job)) {
        if (!job.requestId || !job.sessionId) {
          toolCancellations.value[job.jobId] = { job, phase: 'rejected' }
          return
        }
        toolCancellations.value[job.jobId] = { job: { ...job }, phase: 'waitingAck' }
        const result = getSocketClient().sendInterrupt(job.sessionId, job.requestId, 'manual')
        if (result.status !== 'accepted') {
          finishCancellation(job.jobId, result.status)
          ElMessage.warning(t(`trace.cancel.${result.status}`))
          return
        }
        cancellationTimers.set(job.jobId, setTimeout(() => finishCancellation(job.jobId, 'unknown'), 15000))
        if (!cancellationPollTimer && !cancellationPolling) cancellationPollTimer = setTimeout(pollCancellationTerminals, 1000)
        return
      }
      const result = job.source === 'heartbeat'
        ? (job.data?.goalId
          ? await domain.cancelHeartbeatGoal(String(job.data.goalId), 'user_cancelled_from_job_panel')
          : await domain.resolveCompanionOpportunity(job.jobId, { request_id: job.requestId, outcome: 'cancelled', reason: 'user_cancelled_from_job_panel' }))
        : await domain.cancelSchedule(job.runId || job.jobId)
      if (result?.ok) {
        ElMessage.success(t('trace.message.jobStopped'))
        await domain.loadCompanionRuntime()
      }
    } finally {
      if (!cancellationTimers.has(job.jobId)) removePending(job.jobId)
    }
  }

  watch(jobs, (currentJobs) => currentJobs.forEach(observeCancellationTerminal))
  onMounted(() => {
    const socket = getSocketClient()
    socket.on(SocketEvents.INTERRUPT_ACK, handleCancellationAck)
    socket.on(SocketEvents.DISCONNECT, handleCancellationDisconnect)
    window.addEventListener('companion:job', handleCancellationJob)
  })
  onBeforeUnmount(() => {
    disposed = true
    const socket = getSocketClient()
    socket.off(SocketEvents.INTERRUPT_ACK, handleCancellationAck)
    socket.off(SocketEvents.DISCONNECT, handleCancellationDisconnect)
    window.removeEventListener('companion:job', handleCancellationJob)
    for (const timer of cancellationTimers.values()) clearTimeout(timer)
    cancellationTimers.clear()
    if (cancellationPollTimer) clearTimeout(cancellationPollTimer)
  })

  return { cancelCompanionJob, cancellingJobIds, toolCancellationLabel, canCancelCompanionJob }
}
