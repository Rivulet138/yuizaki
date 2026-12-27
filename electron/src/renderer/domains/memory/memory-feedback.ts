import type { MemoryIndexCleanupStatus } from '@/api/clients/memory-client'
import { t } from '@/i18n'

export const memoryIndexLabel = (status?: string) => ({
  indexed: t('memoryPanel.indexIndexed'),
  pending: t('memoryPanel.indexPending'),
  failed: t('memoryPanel.indexFailed'),
  excluded: t('memoryPanel.indexExcluded'),
}[status || ''] || t('memoryPanel.indexNotReported'))
export const memoryDeletionNote = () => t('memoryPanel.deletionNote')

export const memoryIndexCleanupStatus = (result: unknown): MemoryIndexCleanupStatus => {
  const status = result && typeof result === 'object' ? (result as { index_cleanup_status?: unknown }).index_cleanup_status : undefined
  return status === 'complete' || status === 'pending' ? status : 'unknown'
}
export const memoryDeletionResultText = (result: unknown, authorityMessage: string) => {
  const cleanup = memoryIndexCleanupStatus(result)
  if (cleanup === 'complete') return authorityMessage + ' · ' + t('memoryPanel.cleanupComplete')
  return authorityMessage + ' · ' + (cleanup === 'pending'
    ? t('memoryPanel.cleanupPending')
    : t('memoryPanel.cleanupUnknown'))
}
