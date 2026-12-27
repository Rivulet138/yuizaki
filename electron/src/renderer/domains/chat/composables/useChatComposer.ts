import { computed, ref, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useChatStore } from '@/stores/chatStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useI18n } from '@/i18n'
import type { ChatAttachment, ChatOptions } from '@/../shared/types'
import type { useSessionDrafts } from './useSessionDrafts'
import type { useSessionViewState } from './useSessionViewState'

type ComposerOptions = {
  chatState: ReturnType<typeof useChatStore>['state']
  chatOptions: ChatOptions
  inputText: Ref<string>
  attachments: Ref<ChatAttachment[]>
  attachmentReads: Ref<number>
  buildComposerMessage: () => string
  sessionDrafts: ReturnType<typeof useSessionDrafts>
  sessionViewState: ReturnType<typeof useSessionViewState>
  isDisposed: () => boolean
  scrollToBottom: () => unknown
}

export function useChatComposer({
  chatState, chatOptions, inputText, attachments, attachmentReads,
  buildComposerMessage, sessionDrafts, sessionViewState, isDisposed, scrollToBottom,
}: ComposerOptions) {
  const chatStore = useChatStore()
  const sessionStore = useSessionStore()
  const { t } = useI18n()
  const expandedComposerVisible = ref(false)
  const expandedComposerText = ref('')
  const resetExpandedComposer = () => {
    expandedComposerVisible.value = false
    expandedComposerText.value = ''
  }

  const canSendComposer = computed(() => attachmentReads.value === 0 && Boolean(inputText.value.trim() || attachments.value.length))

  const openExpandedComposer = () => {
    expandedComposerText.value = inputText.value
    expandedComposerVisible.value = true
  }

  const applyExpandedComposer = () => {
    inputText.value = expandedComposerText.value
    expandedComposerVisible.value = false
  }

  const sendExpandedComposer = () => {
    inputText.value = expandedComposerText.value
    expandedComposerVisible.value = false
    handleSendComposer()
  }

  const handleSendComposer = () => {
    if (chatState.isGenerating || attachmentReads.value > 0) return
    if (attachments.value.some((attachment) => attachment.kind !== 'text')) {
      ElMessage.warning(t('chat.attachment.supported'))
      return
    }
    const text = buildComposerMessage().trim()
    if (!text) return
    const sessionId = sessionStore.activeSessionId
    const workspaceId = chatState.currentWorkspaceId
    const sentDraft = inputText.value
    const sentAttachments = attachments.value.map((attachment) => ({ ...attachment }))
    const restoreFailedDraft = () => {
      const active = !isDisposed() && sessionStore.activeSessionId === sessionId && chatState.currentWorkspaceId === workspaceId
      const currentDraft = active ? inputText.value : sessionDrafts.getDraft(sessionId, workspaceId)
      const restoredDraft = currentDraft === sentDraft ? currentDraft : [sentDraft, currentDraft].filter(Boolean).join('\n\n')
      const currentAttachments = active ? attachments.value : sessionViewState.getAttachments(sessionId)
      const restoredAttachments = [...new Map([...sentAttachments, ...currentAttachments].map((attachment) => [attachment.id, attachment])).values()]
      sessionDrafts.setDraft(sessionId, restoredDraft, workspaceId)
      sessionViewState.setAttachments(sessionId, restoredAttachments)
      if (active) {
        inputText.value = restoredDraft
        attachments.value = restoredAttachments
      }
      sessionDrafts.flushDrafts()
    }
    if (chatStore.sendChat(text, { chatOptions, onFailure: restoreFailedDraft })) {
      sessionDrafts.clearDraft(sessionId, workspaceId)
      sessionViewState.setAttachments(sessionStore.activeSessionId, [])
      inputText.value = ''
      attachments.value = []
      void scrollToBottom()
    }
  }

  return {
    expandedComposerVisible,
    expandedComposerText,
    resetExpandedComposer,
    canSendComposer,
    openExpandedComposer,
    applyExpandedComposer,
    sendExpandedComposer,
    handleSendComposer,
  }
}
