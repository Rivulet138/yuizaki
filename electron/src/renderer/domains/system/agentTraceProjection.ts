import { t } from '@/i18n'
import type {
  PlannerTrace,
  RuntimeLoopRecord,
  ScheduleTask,
  SchedulerRunRecord,
  StepConditionRecord,
  StepExecutionRecord,
} from '@/../shared/agent'

export type TagType = 'success' | 'warning' | 'danger' | 'info' | 'primary'
export type TraceFilter = 'all' | 'planner' | 'steps' | 'scheduler' | 'runtime_loop'
export type StatusFilter = 'all' | 'ok' | 'error' | 'partial'
export interface TraceEntry {
  traceType: TraceFilter
  timestamp: string
  kind?: string
  status?: string
  goal?: string
  task_name?: string
  mode?: string
  stage?: string
  summary?: string
  intent?: string
  urgency?: string
  autonomy_mode?: string
  top_route_reason?: string
  agent_id?: string
  agent_role?: string
  owner_agent_id?: string
  owner_agent_role?: string
  route_reason?: string
  run_id?: string
  job_id?: string
  conversation_id?: string
  operation_id?: string
  turn_id?: string
  step_index?: number
}

export interface StepDisplay {
  step_id: string
  kind: string
  status: string
  title: string
  description: string
  depends_on: string[]
  condition?: StepConditionRecord | null
  tool?: string | null
  args?: Record<string, unknown> | null
  success?: boolean | null
  error?: string | null
  reply_preview?: string | null
  owner_agent_id?: string | null
  owner_agent_role?: string | null
  route_reason?: string | null
  capability_id?: string | null
  capability_type?: string | null
  capability_kind?: string | null
}

export interface TraceGroup {
  requestId: string
  planner: number
  steps: number
  scheduler: number
  runtimeLoop: number
  entries: TraceEntry[]
  stepChain: StepDisplay[]
  runtimeLoopEntries: TraceEntry[]
  schedulerEntries: TraceEntry[]
  status: string
  summary: string
  firstTimestamp: string
  lastTimestamp: string
  ownerRoles: string[]
  conversationId?: string
  operationId?: string
  turnId?: string
  runId?: string
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function stringField(record: Record<string, unknown> | null | undefined, key: string) {
  const value = record?.[key]
  return typeof value === 'string' && value.trim() ? value : undefined
}

export function fallbackTraceRequestId(type: TraceFilter, index: number, timestamp?: string, label?: string | null) {
  const suffix = label?.trim() || timestamp || String(index + 1)
  return t('trace.fallbackRequestId', { type, index: index + 1, label: suffix })
}

export function traceEntryFromPlanner(item: PlannerTrace): TraceEntry {
  return {
    traceType: 'planner', timestamp: item.timestamp || '', goal: item.goal, mode: item.mode,
    conversation_id: item.conversation_id || undefined,
    operation_id: item.operation_id || undefined,
    turn_id: item.turn_id || undefined,
    run_id: item.run_id || undefined,
    step_index: item.step_index ?? undefined,
  }
}

export function traceGroupCount(group: TraceGroup, filter: TraceFilter) {
  if (filter === 'all') return group.entries.length
  if (filter === 'runtime_loop') return group.runtimeLoop
  return group[filter]
}

export function traceEntryFromStep(item: StepExecutionRecord): TraceEntry {
  return {
    traceType: 'steps',
    timestamp: item.timestamp || '',
    kind: item.kind,
    status: item.status,
    goal: item.title || undefined,
    task_name: item.tool || undefined,
    owner_agent_id: item.owner_agent_id || undefined,
    owner_agent_role: item.owner_agent_role || undefined,
    route_reason: item.route_reason || undefined,
  }
}

export function traceEntryFromScheduler(item: SchedulerRunRecord): TraceEntry {
  return {
    traceType: 'scheduler',
    timestamp: item.timestamp || '',
    task_name: item.task_name,
    mode: item.mode,
    status: item.status,
    summary: item.summary || undefined,
    run_id: item.run_id || undefined,
    job_id: item.job_id || undefined,
    owner_agent_id: item.owner_agent_id || undefined,
    owner_agent_role: item.owner_agent_role || undefined,
    route_reason: item.route_reason || undefined,
    conversation_id: item.conversation_id || undefined,
    operation_id: item.operation_id || undefined,
    turn_id: item.turn_id || undefined,
    step_index: item.step_index ?? undefined,
  }
}

export function traceEntryFromRuntimeLoop(item: RuntimeLoopRecord): TraceEntry {
  const data = isRecord(item.data) ? item.data : null
  return {
    traceType: 'runtime_loop',
    timestamp: item.timestamp || '',
    stage: item.stage,
    status: item.status,
    summary: item.summary,
    intent: stringField(data, 'intent'),
    urgency: stringField(data, 'urgency'),
    autonomy_mode: stringField(data, 'autonomy_mode'),
    top_route_reason: stringField(data, 'top_route_reason'),
    agent_id: item.agent_id || undefined,
    agent_role: item.agent_role || undefined,
    conversation_id: item.conversation_id || undefined,
    operation_id: item.operation_id || undefined,
    turn_id: item.turn_id || undefined,
    run_id: item.run_id || undefined,
    step_index: item.step_index ?? undefined,
  }
}

export function stepDisplayFromExecution(item: StepExecutionRecord): StepDisplay {
  return {
    step_id: item.step_id || 'step',
    kind: item.kind,
    status: item.status,
    title: item.title || item.step_id || t('trace.untitledStep'),
    description: item.prompt || '',
    depends_on: item.depends_on || [],
    condition: item.condition,
    tool: item.tool,
    args: item.args,
    success: item.success,
    error: item.error,
    reply_preview: item.reply_preview,
    owner_agent_id: item.owner_agent_id,
    owner_agent_role: item.owner_agent_role,
    route_reason: item.route_reason,
    capability_id: item.capability_id,
    capability_type: item.capability_type,
    capability_kind: item.capability_kind,
  }
}

export function inferGroupStatus(group: TraceGroup) {
  const statuses = group.entries.map(entry => entry.status || '').filter(Boolean)
  if (statuses.some(status => normalizeStatus(status) === 'error')) return 'error'
  if (statuses.some(status => normalizeStatus(status) === 'partial')) return 'partial'
  if (statuses.some(status => normalizeStatus(status) === 'ok')) return 'ok'
  return 'pending'
}

export function normalizeStatus(status?: string | null): StatusFilter | 'pending' {
  const raw = String(status || '').toLowerCase()
  if (raw.includes('error') || raw.includes('fail')) return 'error'
  if (raw.includes('skip') || raw.includes('partial') || raw.includes('empty')) return 'partial'
  if (raw === 'ok' || raw.includes('success') || raw.includes('complete')) return 'ok'
  return 'pending'
}

export function statusTagType(status?: string | null): TagType {
  const normalized = normalizeStatus(status)
  if (normalized === 'ok') return 'success'
  if (normalized === 'error') return 'danger'
  if (normalized === 'partial') return 'warning'
  return 'info'
}

export function statusLabel(status?: string | null) {
  const value = status?.trim().toLowerCase()
  if (!value || value === 'pending') return t('trace.status.pending')
  if (value === 'queued') return t('trace.scheduleStatus.queued')
  if (value === 'running' || value === 'started') return t('trace.scheduleStatus.running')
  if (value === 'interrupted') return t('trace.scheduleStatus.interrupted')
  if (value === 'cancelled' || value === 'canceled') return t('trace.status.cancelled')
  if (value === 'timed_out' || value === 'timeout') return t('trace.status.timedOut')
  if (value === 'skipped') return t('trace.status.skipped')
  if (['ok', 'success', 'succeeded', 'complete', 'completed'].includes(value)) return t('trace.status.ok')
  if (value === 'error' || value === 'failed') return t('trace.status.failed')
  if (value === 'partial' || value === 'empty') return t('trace.status.partial')
  if (value === 'unknown_effect') return t('trace.jobStatus.unknownEffect')
  return t('trace.status.unknown')
}

export function groupSearchText(group: TraceGroup) {
  return [
    group.requestId,
    group.summary,
    group.status,
    ...group.ownerRoles,
    ...group.entries.flatMap(entry => [entry.traceType, entry.kind, entry.status, entry.goal, entry.task_name, entry.stage, entry.summary, entry.agent_id, entry.agent_role, entry.owner_agent_id, entry.owner_agent_role, entry.route_reason]),
    ...group.stepChain.flatMap(step => [step.step_id, step.title, step.description, step.tool, step.owner_agent_id, step.owner_agent_role, step.route_reason, step.capability_id, step.capability_kind]),
  ].filter(Boolean).join(' ').toLowerCase()
}

export function formatTime(timestamp?: string) {
  if (!timestamp) return '-'
  const parts = timestamp.split('T')
  if (parts.length > 1) return parts[1].replace('Z', '').slice(0, 8)
  return timestamp
}

export function formatDateTime(timestamp?: ScheduleTask['next_run_at']) {
  if (!timestamp) return '-'
  const date = new Date(timestamp * 1000)
  if (Number.isNaN(date.getTime())) return '-'
  return date.toLocaleString()
}

export function formatArgs(args?: Record<string, unknown> | null) {
  if (!args) return '{}'
  try {
    return JSON.stringify(args)
  } catch {
    return '{...}'
  }
}

export const formatStepCondition = (step: Pick<StepDisplay, 'condition'>) => {
  const condition = step.condition
  if (!condition) return ''
  return formatConditionRecord(condition)
}

export const formatConditionRecord = (condition: StepConditionRecord): string => {
  const source = condition.source_step_id || 'dependency'
  const statusIn = Array.isArray(condition.status_in) ? condition.status_in.map(String) : []
  const statusNotIn = Array.isArray(condition.status_not_in) ? condition.status_not_in.map(String) : []
  const contentContains = Array.isArray(condition.content_contains) ? condition.content_contains.map(String) : []
  const errorContains = Array.isArray(condition.error_contains) ? condition.error_contains.map(String) : []
  const parts: string[] = []
  if (condition.source_step_id) parts.push(source)
  if (statusIn.length) parts.push(`status in [${statusIn.join(', ')}]`)
  if (statusNotIn.length) parts.push(`status not in [${statusNotIn.join(', ')}]`)
  if (contentContains.length) parts.push(`content has [${contentContains.join(', ')}]`)
  if (errorContains.length) parts.push(`error has [${errorContains.join(', ')}]`)
  if (condition.all_of?.length) parts.push(`all(${condition.all_of.map(formatConditionRecord).join('; ')})`)
  if (condition.any_of?.length) parts.push(`any(${condition.any_of.map(formatConditionRecord).join('; ')})`)
  if (condition.none_of?.length) parts.push(`none(${condition.none_of.map(formatConditionRecord).join('; ')})`)
  const prefix = condition.mode === 'skip_if' ? 'skip if' : 'continue if'
  return `${prefix} ${parts.length ? parts.join(' && ') : source}`
}
