import { currentLocale, t } from '@/i18n'
import type { MemoryDoc } from './composables/useMemoryDomain'

type MemoryContent = Pick<MemoryDoc, 'text' | 'type' | 'metadata'>

const typeLabels = {
  fact: 'memoryView.docTypeFact',
  preference: 'memoryView.docTypePreference',
  event: 'memoryView.docTypeEvent',
  promise: 'memoryView.docTypePromise',
  taboo: 'memoryView.docTypeTaboo',
  summary: 'memoryView.docTypeSummary',
  chat: 'memoryView.docTypeChat',
} as const

const stateLabels = {
  active: 'memoryView.availableForChat',
  forgotten: 'memoryView.paused',
  expired: 'memoryView.stateExpired',
  scheduled: 'memoryView.stateScheduled',
  superseded: 'memoryView.stateSuperseded',
  rejected: 'memoryView.stateRejected',
  invalid: 'memoryView.stateInvalid',
} as const

const moodLabels = {
  tired: 'memoryView.snapshotMoodTired',
  gentle: 'memoryView.snapshotMoodGentle',
  warm: 'memoryView.snapshotMoodWarm',
  curious: 'memoryView.snapshotMoodCurious',
  neutral: 'memoryView.snapshotMoodNeutral',
} as const

const lookup = (labels: Record<string, string>, value?: string) =>
  value && Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : undefined

// Only convert records produced by the companion's automatic status recorder.
// A user's own memo, or the stored text used by save/restore, stays untouched.
const statusRecord = /^結崎 .+ 产生了一次关系事件: kind=(state_snapshot|mood_shift|trust_shift|care_signal), mood=([^,]+), affinity=-?\d+(?:\.\d+)?, energy=-?\d+(?:\.\d+)?$/

export function systemMemorySummary(doc: MemoryContent): string | null {
  if (doc.metadata?.event_type !== 'relationship_state') return null
  const match = statusRecord.exec(doc.text)
  if (!match) return null
  const [, kind, mood] = match
  if (kind === 'trust_shift') return t('memoryView.snapshotTrustShift')
  if (kind === 'care_signal') return t('memoryView.snapshotCareSignal')
  const moodKey = lookup(moodLabels, mood)
  if (!moodKey) return t(kind === 'mood_shift' ? 'memoryView.snapshotMoodChanged' : 'memoryView.snapshotRecorded')
  return t(kind === 'mood_shift' ? 'memoryView.snapshotMoodShift' : 'memoryView.snapshotMood', { mood: t(moodKey) })
}

export const memoryTypeLabel = (type?: string) => t(lookup(typeLabels, type) ?? 'memoryView.memoryFallback')
export const memoryDocTitle = (doc: MemoryContent) => systemMemorySummary(doc) ? t('memoryView.snapshotTitle') : memoryTypeLabel(doc.type)
export const memoryContentLabel = (doc: MemoryContent) => systemMemorySummary(doc) ?? doc.text
export const memoryStateLabel = (state?: string) => t(lookup(stateLabels, state) ?? 'memoryView.stateFallback')

export function memoryUpdatedLabel(doc: MemoryDoc): string {
  const raw = doc.updated_at ?? doc.metadata?.updated_at ?? doc.metadata?.timestamp
  if (typeof raw !== 'string' || !raw.trim()) return t('memoryView.updatedUnknown')
  const updated = new Date(raw)
  return Number.isFinite(updated.getTime())
    ? t('memoryView.updatedAt', { date: updated.toLocaleString(currentLocale.value, { dateStyle: 'medium', timeStyle: 'short' }) })
    : t('memoryView.updatedUnknown')
}
