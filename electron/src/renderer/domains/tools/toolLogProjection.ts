import type { RuntimeLoopRecord, StepExecutionRecord } from '../../../shared/agent'
import { projectToolActionStatus, toolEvidenceFromRecord, type ToolActionStatus } from './toolActionProjection'

type Translate = (key: string, params?: Record<string, string | number | boolean | null | undefined>) => string
export type ToolLogTagType = 'success' | 'warning' | 'danger' | 'info' | 'primary'

export interface ToolLogItem {
  time: string
  text: string
  source: string
  status?: string | null
  sortKey: string
  actionStatus?: ToolActionStatus
  evidence?: string[]
}

export function formatTraceTime(timestamp?: string): string {
  if (!timestamp) return '-'
  const parts = timestamp.split('T')
  if (parts.length > 1) return parts[1].replace('Z', '').slice(0, 8)
  return timestamp
}

export function toolLogTagType(status?: string | null): ToolLogTagType {
  const raw = String(status || '').toLowerCase()
  if (raw.includes('error') || raw.includes('fail')) return 'danger'
  if (raw.includes('skip') || raw.includes('partial')) return 'warning'
  if (raw.includes('completed') && !raw.includes('verified')) return 'info'
  if (raw === 'ok' || raw.includes('success') || raw.includes('complete')) return 'success'
  return 'info'
}

export function toolLogFromStep(step: StepExecutionRecord, translate: Translate): ToolLogItem {
  const capability = step.capability_id || step.tool || step.capability_kind || step.kind
  const result = step.error
    ? translate('tools.log.stepFailed', { error: step.error })
    : (step.title || step.reply_preview || step.status || translate('tools.log.recorded'))
  return {
    time: formatTraceTime(step.timestamp),
    text: `${capability} · ${result}`,
    source: 'trace',
    status: step.status,
    sortKey: step.timestamp || '',
    actionStatus: projectToolActionStatus(step.status, undefined),
    evidence: toolEvidenceFromRecord(step),
  }
}

export function toolLogFromRuntimeLoop(loop: RuntimeLoopRecord): ToolLogItem | null {
  const data = loop.data && typeof loop.data === 'object' && !Array.isArray(loop.data) ? loop.data : null
  const capability = data && typeof data.capability_id === 'string'
    ? data.capability_id
    : data && typeof data.capability_kind === 'string'
      ? data.capability_kind
      : null
  if (!capability && loop.stage !== 'tool_call') return null
  return {
    time: formatTraceTime(loop.timestamp),
    text: `${capability || loop.stage} · ${loop.summary || loop.status}`,
    source: 'runtime',
    status: loop.status,
    sortKey: loop.timestamp || '',
    actionStatus: projectToolActionStatus(loop.status, data?.verificationStatus ?? data?.verification_status),
    evidence: toolEvidenceFromRecord(data || {}),
  }
}

