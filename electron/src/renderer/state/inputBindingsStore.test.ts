import { afterEach, describe, expect, it, vi } from 'vitest'
import { useInputBindingsStore } from './inputBindingsStore'

vi.mock('@/i18n', () => ({ t: (key: string) => key }))

afterEach(() => vi.unstubAllGlobals())

describe('browser input binding persistence', () => {
  it('reports failed writes and retains the previous bindings', async () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: vi.fn((key: string, value: string) => { values.set(key, value) }),
    }
    vi.stubGlobal('window', { localStorage: storage })
    const store = useInputBindingsStore()
    await store.load()
    await store.update({ pushToTalk: { enabled: true } })
    expect(store.state.settings.pushToTalk.enabled).toBe(true)

    storage.setItem.mockImplementation(() => { throw new Error('storage unavailable') })
    await expect(store.update({ pushToTalk: { enabled: false } })).rejects.toThrow('misc.browserCannotSaveShortcuts')
    expect(store.state.settings.pushToTalk.enabled).toBe(true)
    expect(store.state.error).toBe('misc.browserCannotSaveShortcuts')
    await expect(store.reset()).rejects.toThrow('misc.browserCannotSaveShortcuts')
    expect(store.state.settings.pushToTalk.enabled).toBe(true)
    expect(() => store.setBrowserShortcutsEnabled(false)).toThrow('misc.browserCannotSaveInputScope')
    expect(store.state.error).toBe('misc.browserCannotSaveInputScope')
  })
})
