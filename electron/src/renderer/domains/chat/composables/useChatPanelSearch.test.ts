import { effectScope, nextTick, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@/../shared/types'
import { useChatPanelSearch } from './useChatPanelSearch'

describe('chat panel message search', () => {
  const scopes: ReturnType<typeof effectScope>[] = []

  afterEach(() => {
    for (const scope of scopes.splice(0)) scope.stop()
    vi.unstubAllGlobals()
  })

  const setup = () => {
    const focus = vi.fn()
    const select = vi.fn()
    const findInput = vi.fn(() => ({ focus, select }))
    vi.stubGlobal('document', { querySelector: findInput })

    const messages: ChatMessage[] = [
      { role: 'user', content: 'alpha' },
      { role: 'assistant', content: 'beta' },
      { role: 'assistant', content: 'alpha again' },
    ]
    const scrollIntoView = vi.fn()
    const findMessage = vi.fn(() => ({ scrollIntoView }))
    const messagesContainer = ref({ querySelector: findMessage } as unknown as HTMLElement)
    const scope = effectScope()
    scopes.push(scope)
    const search = scope.run(() => useChatPanelSearch({
      messages: () => messages,
      messageRoleLabel: (role) => role,
      messagesContainer,
    }))!
    return { search, findInput, focus, select, findMessage, scrollIntoView }
  }

  it.each(['ctrlKey', 'metaKey'] as const)('focuses and selects on opening with %s+F', async (modifier) => {
    const { search, findInput, focus, select } = setup()
    const preventDefault = vi.fn()
    const event = { key: 'F', [modifier]: true, preventDefault } as unknown as KeyboardEvent

    search.handleGlobalKeydown(event)
    await nextTick()
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(search.messageSearch.visible).toBe(true)
    expect(findInput).toHaveBeenCalledWith('.chat-search-input input')
    expect(focus).toHaveBeenCalledOnce()
    expect(select).toHaveBeenCalledOnce()

    search.handleGlobalKeydown(event)
    await nextTick()
    expect(focus).toHaveBeenCalledOnce()
  })

  it('scrolls to matches, wraps navigation, and resets when toggled closed', async () => {
    const { search, focus, findMessage, scrollIntoView } = setup()
    search.toggleMessageSearch()
    search.messageSearch.query = ' alpha '
    await nextTick()
    await nextTick()
    expect(focus).toHaveBeenCalledOnce()
    expect(search.searchResultLabel.value).toBe('1/2')
    expect(findMessage).toHaveBeenLastCalledWith('[data-message-index="0"]')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' })

    search.jumpSearchResult(-1)
    await nextTick()
    expect(search.activeSearchMessageIndex.value).toBe(2)
    expect(findMessage).toHaveBeenLastCalledWith('[data-message-index="2"]')

    search.toggleMessageSearch()
    expect(search.messageSearch).toEqual({ visible: false, query: '', activeMatchIndex: -1 })
    expect(search.searchResultLabel.value).toBe('0/0')
  })
})
