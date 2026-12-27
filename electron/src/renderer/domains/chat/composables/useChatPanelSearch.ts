import { nextTick, type Ref } from 'vue'
import type { ChatMessage } from '@/../shared/types'
import { useMessageSearch } from './useMessageSearch'

type ChatPanelSearchOptions = {
  messages: () => ChatMessage[]
  messageRoleLabel: (role: ChatMessage['role']) => string
  messagesContainer: Ref<HTMLElement | null>
}

export function useChatPanelSearch({ messages, messageRoleLabel, messagesContainer }: ChatPanelSearchOptions) {
  const {
    state: messageSearch,
    matches: messageSearchMatches,
    activeMessageIndex: activeSearchMessageIndex,
    resultLabel: searchResultLabel,
    close: closeMessageSearch,
    toggle: toggleMessageSearchState,
    jump: jumpSearchResult,
    handleGlobalKeydown: handleMessageSearchKeydown,
  } = useMessageSearch({
    messages,
    roleLabel: messageRoleLabel,
    onMatchSelected: (index) => scrollToMessage(index),
  })

  const scrollToMessage = (index: number) => nextTick(() => {
    const container = messagesContainer.value
    if (!container) return
    const target = container.querySelector<HTMLElement>(`[data-message-index="${index}"]`)
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })

  const focusMessageSearchInput = () => nextTick(() => {
    const input = document.querySelector<HTMLInputElement>('.chat-search-input input')
    input?.focus()
    input?.select()
  })

  const toggleMessageSearch = () => {
    toggleMessageSearchState()
    if (messageSearch.visible) focusMessageSearchInput()
  }

  const handleGlobalKeydown = (event: KeyboardEvent) => {
    const wasOpen = messageSearch.visible
    handleMessageSearchKeydown(event)
    if (!wasOpen && messageSearch.visible) focusMessageSearchInput()
  }

  return {
    messageSearch,
    messageSearchMatches,
    activeSearchMessageIndex,
    searchResultLabel,
    closeMessageSearch,
    jumpSearchResult,
    scrollToMessage,
    toggleMessageSearch,
    handleGlobalKeydown,
  }
}
