import { describe, expect, it, vi } from 'vitest'
import { memoryPanelMessages } from '@/i18n/memoryPanelMessages'

const locale = vi.hoisted(() => ({ value: 'en-US' as 'zh-CN' | 'en-US' | 'ja-JP' }))
vi.mock('@/i18n', () => ({
  currentLocale: locale,
  t: (key: string) => (memoryPanelMessages[locale.value] as Record<string, string>)[key] ?? key,
}))
import { memoryDeletionNote, memoryDeletionResultText, memoryIndexCleanupStatus, memoryIndexLabel } from './memory-feedback'

describe('localized memory authority feedback', () => {
  it.each(['complete', 'pending', 'unknown'])('preserves authority confirmation for %s cleanup', cleanup => {
    locale.value = 'en-US'
    const result = { status: 'authority_deleted', index_cleanup_status: cleanup }
    const message = memoryDeletionResultText(result, 'Authority record deleted')
    expect(message).toContain('Authority record deleted')
    expect(memoryIndexCleanupStatus(result)).toBe(cleanup)
    if (cleanup !== 'complete') expect(message).toContain('without repeating deletion')
  })
  it('keeps missing cleanup confirmation separate from saved index status', () => {
    locale.value = 'en-US'
    expect(memoryIndexCleanupStatus({ status: 'deleted', index_status: 'excluded' })).toBe('unknown')
    expect(memoryIndexLabel('pending')).toContain('Authority saved')
    expect(memoryDeletionNote()).toContain('Chat history, summaries and existing backups remain unchanged')
  })
})
