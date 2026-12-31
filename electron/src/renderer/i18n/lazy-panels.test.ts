import { describe, expect, it } from 'vitest'
import { loadMessagesForPanel, setLocale, t } from './index'

describe('lazy panel dictionaries', () => {
  it('loads settings labels before the panel renders and preserves the active locale', async () => {
    await setLocale('en-US', { persistSettings: false })
    await loadMessagesForPanel('settings')
    expect(t('settings.title')).not.toBe('settings.title')
    expect(t('settings.title')).toMatch(/settings/i)
    await setLocale('zh-CN', { persistSettings: false })
    expect(t('settings.title')).toMatch(/设置/)
  })

  it('loads messages for a panel while leaving unrelated dictionaries deferred', async () => {
    await loadMessagesForPanel('settings')
    expect(t('memoryPanel.title')).toBe('memoryPanel.title')
    await loadMessagesForPanel('memory')
    expect(t('memoryPanel.title')).not.toBe('memoryPanel.title')
  })
})
