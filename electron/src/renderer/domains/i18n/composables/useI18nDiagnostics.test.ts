import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'
import { i18nClient } from '@/api/client'
import { useI18nDiagnostics } from './useI18nDiagnostics'

vi.mock('@/app/composables/usePanelLifecycle', () => ({ usePanelLifecycle: () => ({ active: { value: true } }) }))
vi.mock('element-plus', () => ({ ElMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/shared/errors/describe-error', () => ({ describeFailure: (error: Error) => error.message }))
vi.mock('@/api/client', () => ({ i18nClient: { locales: vi.fn(), messages: vi.fn(), message: vi.fn(), errorMessage: vi.fn() } }))
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
let scope: EffectScope
const setup = () => {
  scope = effectScope()
  return scope.run(() => useI18nDiagnostics())!
}
beforeEach(() => vi.clearAllMocks())
afterEach(() => scope?.stop())

describe('i18n request ordering', () => {
  it('loads dictionaries only on demand and previews another locale without editing the backend', async () => {
    vi.mocked(i18nClient.locales).mockResolvedValue({ current: 'zh-CN', available: ['zh-CN', 'ja-JP'], localeNames: {} })
    vi.mocked(i18nClient.messages).mockRejectedValueOnce(new Error('dictionary unavailable'))
    const state = setup()
    await state.loadAll()
    expect(i18nClient.messages).not.toHaveBeenCalled()
    state.selectedLocale.value = 'ja-JP'
    await state.setDictionaryOpen(true)
    expect(i18nClient.messages).toHaveBeenCalledWith('ja-JP')
    expect(state.currentLocale.value).toBe('zh-CN')
    expect(state.messages.value).toEqual({})
    expect(state.dictionaryError.value).toBe('dictionary unavailable')
  })

  it('discards a late lookup error after the selected locale changes', async () => {
    let fail!: (error: Error) => void
    vi.mocked(i18nClient.message).mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))
    const state = setup()
    state.messageKey.value = 'key'
    state.selectedLocale.value = 'zh-CN'
    const pending = state.lookupMessage()
    state.selectedLocale.value = 'en-US'
    fail(new Error('stale failure'))
    await pending
    expect(state.lastLookup.value).toBe('')
    expect(state.lookupFailed.value).toBe(false)
    expect(state.lookupKind.value).toBe('')
  })

  it('keeps lookup errors concise and diagnostic detail separate', async () => {
    vi.mocked(i18nClient.message).mockRejectedValueOnce(new Error('Request failed with status code 500'))
    const state = setup()
    state.messageKey.value = 'missing.key'
    await state.lookupMessage()
    expect(state.lastLookup.value).toBe('misc.translationLookupFailed')
    expect(state.lookupErrorDetail.value).toBe('Request failed with status code 500')
  })

  it('rejects an older dictionary after the preview language changes', async () => {
    const oldMessages = deferred<Awaited<ReturnType<typeof i18nClient.messages>>>()
    vi.mocked(i18nClient.locales).mockResolvedValue({ current: 'zh-CN', available: ['zh-CN', 'en-US'], localeNames: {} })
    vi.mocked(i18nClient.messages).mockReturnValueOnce(oldMessages.promise).mockResolvedValueOnce({ messages: { newest: true } })
    const state = setup()
    await state.loadAll()
    const refreshing = state.setDictionaryOpen(true)
    state.selectedLocale.value = 'en-US'
    await vi.waitFor(() => expect(state.messages.value).toEqual({ newest: true }))
    oldMessages.resolve({ messages: { old: true } })
    await refreshing
    expect(state.currentLocale.value).toBe('zh-CN')
    expect(state.messages.value).toEqual({ newest: true })
    expect(state.loading.value).toBe(false)
  })

  it('discards a closed preview response while a reopened preview is loading', async () => {
    const oldMessages = deferred<Awaited<ReturnType<typeof i18nClient.messages>>>()
    const newMessages = deferred<Awaited<ReturnType<typeof i18nClient.messages>>>()
    vi.mocked(i18nClient.locales).mockResolvedValue({ current: 'en-US', available: ['en-US'], localeNames: {} })
    vi.mocked(i18nClient.messages).mockReturnValueOnce(oldMessages.promise).mockReturnValueOnce(newMessages.promise)
    const state = setup()
    await state.loadAll()
    const old = state.setDictionaryOpen(true)
    await state.setDictionaryOpen(false)
    const latest = state.setDictionaryOpen(true)
    oldMessages.resolve({ messages: { stale: true } })
    await old
    expect(state.dictionaryLoading.value).toBe(true)
    expect(state.messages.value).toEqual({})
    newMessages.resolve({ messages: { latest: true } })
    await latest
    expect(state.messages.value).toEqual({ latest: true })
    expect(state.dictionaryLoading.value).toBe(false)
  })

  it('binds lookups to kind, key, locale and request order', async () => {
    const old = deferred<{ message: string }>()
    vi.mocked(i18nClient.message).mockReturnValueOnce(old.promise)
    vi.mocked(i18nClient.errorMessage).mockResolvedValue({ message: 'new result' })
    const state = setup()
    state.messageKey.value = 'old'
    state.selectedLocale.value = 'zh-CN'
    const first = state.lookupMessage()
    state.messageKey.value = 'new'
    state.selectedLocale.value = 'en-US'
    await state.lookupError()
    old.resolve({ message: 'stale result' })
    await first
    expect(state.lastLookup.value).toBe('new result')
    expect(i18nClient.errorMessage).toHaveBeenCalledWith('new', 'en-US')
    state.selectedLocale.value = 'ja-JP'
    expect(state.lastLookup.value).toBe('')
  })
})
