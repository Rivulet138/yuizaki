import { nextTick, ref, watch, type Ref } from 'vue'
import type { ChatAttachment } from '@/../shared/types'

interface SessionViewState {
  getAttachments: (sessionId?: string | null) => ChatAttachment[]
  setAttachments: (sessionId: string | null | undefined, attachments: ChatAttachment[]) => void
  getScrollPosition: (sessionId?: string | null) => number | null
  setScrollPosition: (sessionId: string | null | undefined, position: number) => void
}

export interface ChatPanelViewportOptions {
  messagesContainer: Ref<HTMLElement | null>
  getCurrentSessionId: () => string
  getCurrentWorkspaceId: () => string
  getMessageCount: () => number
  getCurrentText: () => string
  getAsrPartialText: () => string
  getActiveSessionId: () => string
  getActiveWorkspaceId: () => string
  sessionViewState: SessionViewState
  attachments: Ref<ChatAttachment[]>
  cancelAttachmentReads: () => void
  resetExpandedComposer: () => void
  cancelMessageEdit: () => void
  advanceSelectionEpoch: () => void
}

export function useChatPanelViewport(options: ChatPanelViewportOptions) {
  const showScrollBtn = ref(false)

  const checkScrollPosition = () => {
    const container = options.messagesContainer.value
    if (!container) return
    options.sessionViewState.setScrollPosition(options.getActiveSessionId(), container.scrollTop)
    showScrollBtn.value = container.scrollHeight - container.scrollTop - container.clientHeight > 200
  }

  const scrollToBottom = () => nextTick(() => {
    const container = options.messagesContainer.value
    if (!container) return
    container.scrollTop = container.scrollHeight
    options.sessionViewState.setScrollPosition(options.getActiveSessionId(), container.scrollTop)
    showScrollBtn.value = false
  })

  const restoreSessionScroll = (sessionId = options.getActiveSessionId()) => nextTick(() => {
    const container = options.messagesContainer.value
    if (!container) return
    const savedPosition = options.sessionViewState.getScrollPosition(sessionId)
    container.scrollTop = savedPosition ?? container.scrollHeight
    showScrollBtn.value = container.scrollHeight - container.scrollTop - container.clientHeight > 200
  })

  watch(
    () => [options.getMessageCount(), options.getCurrentText(), options.getAsrPartialText()],
    () => {
      if (!showScrollBtn.value) void scrollToBottom()
    },
  )
  watch(
    () => [options.getActiveSessionId(), options.getActiveWorkspaceId()] as const,
    ([sessionId], previous) => {
      const previousSessionId = previous?.[0]
      options.advanceSelectionEpoch()
      options.cancelAttachmentReads()
      options.resetExpandedComposer()
      options.cancelMessageEdit()
      if (previousSessionId) {
        options.sessionViewState.setAttachments(previousSessionId, options.attachments.value)
        const container = options.messagesContainer.value
        if (container) {
          options.sessionViewState.setScrollPosition(previousSessionId, container.scrollTop)
        }
      }
      options.attachments.value = options.sessionViewState.getAttachments(sessionId)
      restoreSessionScroll(sessionId)
    },
    { immediate: true, flush: 'sync' },
  )

  return {
    showScrollBtn,
    checkScrollPosition,
    scrollToBottom,
    restoreSessionScroll,
  }
}
