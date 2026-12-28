import { reactive, type Ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'
import { useChatStore } from '@/stores/chatStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useI18n } from '@/i18n'
import { memoryClient } from '@/api/clients/memory-client'
import type { ChatMemorySource, ChatMessage } from '@/../shared/types'

type MessageActionsOptions = {
  chatState: ReturnType<typeof useChatStore>['state']
  inputText: Ref<string>
  getSelectionEpoch: () => number
  isDisposed: () => boolean
  messageRoleLabel: (role: ChatMessage['role']) => string
  scrollToBottom: () => void
  scrollToMessage: (index: number) => void
}

export function useMessageActions({
  chatState,
  inputText,
  getSelectionEpoch,
  isDisposed,
  messageRoleLabel,
  scrollToBottom,
  scrollToMessage,
}: MessageActionsOptions) {
  const chatStore = useChatStore()
  const sessionStore = useSessionStore()
  const { t } = useI18n()
  const route = useRoute()
  const router = useRouter()

  const editingMessage = reactive({
    index: -1,
    content: '',
    saving: false,
  })

  const contextMenu = reactive({ visible: false, x: 0, y: 0, index: -1 })
  const openContextMenu = (e: MouseEvent, idx: number, _msg: ChatMessage) => {
    if (editingMessage.index >= 0) return
    contextMenu.visible = true
    contextMenu.x = e.clientX
    contextMenu.y = e.clientY
    contextMenu.index = idx
  }
  const closeContextMenu = () => { contextMenu.visible = false }
  const handleCopy = async (content: string) => { await chatStore.copyMessage(content) }

  const excerptMessage = (content: string, maxLength = 180) => {
    const normalized = content.replace(/\s+/g, ' ').trim()
    return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}...` : normalized
  }

  const quoteMessage = (msg: ChatMessage) => {
    const selectedText = window.getSelection()?.toString().trim()
    const quoteContent = selectedText || msg.content
    const quote = `> ${messageRoleLabel(msg.role)}：${excerptMessage(quoteContent)}\n\n`
    inputText.value = inputText.value.trim()
      ? `${inputText.value.trim()}\n\n${quote}`
      : quote
    closeContextMenu()
    ElMessage.success(t('chat.feedback.quoted'))
    scrollToBottom()
  }

  const handleSetContextStart = (idx: number) => {
    if (chatState.isGenerating) {
      ElMessage.info(t('chat.feedback.interruptFirst'))
      return
    }
    chatStore.setContextStartIndex(idx)
    closeContextMenu()
    scrollToMessage(idx)
    ElMessage.success(t('chat.feedback.contextSet'))
  }

  const handleResetContextStart = () => {
    chatStore.setContextStartIndex(0)
    ElMessage.success(t('chat.feedback.contextRestored'))
  }

  const messageRegenerationIndex = (idx: number) => {
    const message = chatState.messages[idx]
    if (!message) return -1
    if (message.role === 'user') return idx
    for (let index = idx - 1; index >= 0; index -= 1) {
      if (chatState.messages[index]?.role === 'user') return index
    }
    return -1
  }

  const canRegenerateFromIndex = (idx: number) => !chatState.isGenerating && messageRegenerationIndex(idx) >= 0

  const handleDeleteMsg = async (idx: number) => {
    const selectionEpoch = getSelectionEpoch()
    const sessionId = chatState.currentSessionId
    const workspaceId = chatState.currentWorkspaceId
    const message = chatState.messages[idx]
    if (!message) return
    try {
      await ElMessageBox.confirm(t('chat.feedback.deleteMessageHint'), t('chat.feedback.deleteMessageTitle'), {
        confirmButtonText: t('chat.feedback.deleteMessageTitle'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
        confirmButtonClass: 'el-button--danger',
      })
      if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
      const currentIndex = chatState.messages.indexOf(message)
      if (currentIndex < 0) return
      const deleted = await chatStore.deleteMessage(currentIndex, workspaceId)
      if (!deleted) return
      if (message.id !== undefined) {
        sessionStore.noteMessageDeleted(sessionId)
      }
      ElMessage.success(message.id === undefined ? t('chat.feedback.deletedUnsynced') : t('chat.feedback.deletedMessage'))
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      console.warn('[ChatPanel] failed to delete message:', error)
      ElMessage.error(t('chat.feedback.deleteMessageFailed'))
    }
  }

  const startMessageEdit = (idx: number, msg: ChatMessage) => {
    if (chatState.isGenerating) {
      ElMessage.info(t('chat.feedback.editBlocked'))
      return
    }
    editingMessage.index = idx
    editingMessage.content = msg.content
    editingMessage.saving = false
    closeContextMenu()
  }

  const cancelMessageEdit = () => {
    editingMessage.index = -1
    editingMessage.content = ''
    editingMessage.saving = false
  }

  const saveMessageEdit = async (resend: boolean | Event = false) => {
    const index = editingMessage.index
    const message = chatState.messages[index]
    const content = editingMessage.content.trim()
    const shouldResendRequested = resend === true
    const selectionEpoch = getSelectionEpoch()
    const sessionId = chatState.currentSessionId
    const workspaceId = chatState.currentWorkspaceId
    if (!message || !content || editingMessage.saving) return
    editingMessage.saving = true
    try {
      const updated = await chatStore.updateMessage(index, content, workspaceId)
      if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
      if (!updated) { editingMessage.saving = false; return }
      const shouldResend = shouldResendRequested && message.role === 'user'
      cancelMessageEdit()
      if (shouldResend) {
        const currentIndex = chatState.messages.indexOf(message)
        if (currentIndex >= 0) {
          const { removed, sent } = await chatStore.regenerateFromMessage(currentIndex, workspaceId)
          if (removed > 0) sessionStore.noteMessagesDeleted(sessionId, removed)
          if (!isDisposed() && selectionEpoch === getSelectionEpoch()) {
            if (sent) ElMessage.success(t('chat.feedback.savedResent'))
            else ElMessage.warning(t('chat.feedback.savedNotResent'))
          }
          return
        }
      }
      ElMessage.success(t('chat.feedback.updated'))
    } catch (error) {
      if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
      console.warn('[ChatPanel] failed to update message:', error)
      ElMessage.error(t('chat.feedback.updateFailed'))
      editingMessage.saving = false
    }
  }

  const handleRegenerate = async (idx: number) => {
    const selectionEpoch = getSelectionEpoch()
    const sessionId = chatState.currentSessionId
    const sourceIndex = messageRegenerationIndex(idx)
    if (sourceIndex < 0) {
      ElMessage.info(t('chat.feedback.noRegenerate'))
      return
    }
    try {
      const { removed, sent } = await chatStore.regenerateFromMessage(sourceIndex, chatState.currentWorkspaceId)
      if (removed > 0) {
        sessionStore.noteMessagesDeleted(sessionId, removed)
      }
      if (!sent && !isDisposed() && selectionEpoch === getSelectionEpoch()) ElMessage.warning(t('chat.feedback.regenerateFailed'))
    } catch (error) {
      if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
      console.warn('[ChatPanel] failed to regenerate message:', error)
      ElMessage.error(t('chat.feedback.regenerateFailed'))
    }
    if (!isDisposed() && selectionEpoch === getSelectionEpoch()) closeContextMenu()
  }

  const handleCorrectMemory = (source: ChatMemorySource) => {
    const workspaceId = String(route.params.workspaceId || chatState.currentWorkspaceId || 'default')
    void router.push({
      path: `/w/${encodeURIComponent(workspaceId)}/memory`,
      query: { edit: source.id },
    })
  }

  const handleForgetMemory = async (source: ChatMemorySource) => {
    try {
      await ElMessageBox.confirm(t('chat.feedback.forgetHint'), t('chat.feedback.forgetTitle'), {
        confirmButtonText: t('chat.action.hide'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
        confirmButtonClass: 'el-button--danger',
      })
      await memoryClient.softForgetDoc(source.id, {
        reason: 'chat_memory_feedback',
        turn_id: source.traceId,
        session_id: source.sessionId,
      })
      for (const message of chatState.messages) {
        if (!message.memorySources?.length) continue
        message.memorySources = message.memorySources.filter((item) => item.id !== source.id)
        if (Array.isArray(message.memory_trace)) {
          message.memory_trace = message.memory_trace.filter((item) => {
            if (!item || typeof item !== 'object') return true
            const record = item as Record<string, unknown>
            const doc = record.doc && typeof record.doc === 'object' ? record.doc as Record<string, unknown> : record
            return String(doc.id ?? record.document_id ?? '') !== source.id
          })
        }
      }
      ElMessage.success(t('chat.feedback.hidden'))
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      console.warn('[ChatPanel] failed to forget memory:', error)
      ElMessage.error(t('chat.feedback.forgetFailed'))
    }
  }

  const handleClearContext = async () => {
    const selectionEpoch = getSelectionEpoch()
    try {
      await ElMessageBox.confirm(t('chat.feedback.clearContextHint'), t('chat.feedback.clearContextTitle'), {
        confirmButtonText: t('common.clear'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
      })
      if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
      chatStore.clearContext()
      ElMessage.success(t('chat.feedback.contextStarted'))
    } catch {
      // user cancelled
    }
  }
  const handleClearConversation = async () => {
    const selectionEpoch = getSelectionEpoch()
    const sessionId = chatState.currentSessionId
    const workspaceId = chatState.currentWorkspaceId
    try {
      await ElMessageBox.confirm(t('chat.feedback.clearMessagesHint'), t('chat.feedback.clearMessagesTitle'), {
        confirmButtonText: t('chat.feedback.clearMessagesTitle'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
        confirmButtonClass: 'el-button--danger',
      })
      if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
      const clearedPersistedMessages = await chatStore.clearConversationMessages(workspaceId)
      if (clearedPersistedMessages) {
        sessionStore.noteSessionMessagesCleared(sessionId)
      }
      ElMessage.success(t('chat.feedback.cleared'))
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      console.warn('[ChatPanel] failed to clear conversation messages:', error)
      ElMessage.error(t('chat.feedback.clearFailed'))
    }
  }

  return {
    editingMessage,
    contextMenu,
    openContextMenu,
    closeContextMenu,
    handleCopy,
    quoteMessage,
    handleSetContextStart,
    handleResetContextStart,
    canRegenerateFromIndex,
    handleDeleteMsg,
    startMessageEdit,
    cancelMessageEdit,
    saveMessageEdit,
    handleRegenerate,
    handleCorrectMemory,
    handleForgetMemory,
    handleClearContext,
    handleClearConversation,
  }
}
