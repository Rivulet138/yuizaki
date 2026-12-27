import { ref, watch, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from '@/i18n'
import type { ChatMessage } from '@/../shared/types'

type ChatTranslationOptions = {
  inputText: Ref<string>
  sessionId: () => string
  workspaceId: () => string
  target: () => string
  messages: () => ChatMessage[]
  isDisposed: () => boolean
  translateText: (text: string, target: string) => Promise<string>
}

export function useChatTranslation({
  inputText,
  sessionId: getSessionId,
  workspaceId: getWorkspaceId,
  target: getTarget,
  messages: getMessages,
  isDisposed,
  translateText,
}: ChatTranslationOptions) {
  const { t } = useI18n()
  const translationDialogVisible = ref(false)
  const translationResult = ref('')
  const translationDialogTitle = ref(t('chat.dialog.translationTitle'))
  const composerTranslating = ref(false)
  const messageTranslatingIndex = ref<number | null>(null)

  let composerRevision = 0
  let composerTranslationEpoch = 0
  let messageTranslationEpoch = 0
  const translationSource = ref<{ message: ChatMessage; content: string; sessionId: string; workspaceId: string; target: string } | null>(null)
  const translationSourceIsCurrent = () => {
    const source = translationSource.value
    return Boolean(source && !isDisposed() && source.sessionId === getSessionId()
      && source.workspaceId === getWorkspaceId() && source.target === getTarget()
      && getMessages().includes(source.message) && source.message.content === source.content)
  }

  const translateComposerInput = async () => {
    const text = inputText.value.trim()
    if (!text) return
    const epoch = ++composerTranslationEpoch
    const revision = composerRevision
    const sessionId = getSessionId()
    const workspaceId = getWorkspaceId()
    const target = getTarget()
    const isCurrent = () => !isDisposed() && epoch === composerTranslationEpoch && revision === composerRevision
      && sessionId === getSessionId() && workspaceId === getWorkspaceId() && target === getTarget()
    composerTranslating.value = true
    try {
      const translated = await translateText(text, target)
      if (translated && isCurrent()) {
        inputText.value = translated
        ElMessage.success(t('chat.translation.done'))
      }
    } catch (error) {
      if (isCurrent()) {
        console.warn('[ChatPanel] failed to translate composer:', error)
        ElMessage.error(t('chat.translation.failed'))
      }
    } finally {
      if (epoch === composerTranslationEpoch) composerTranslating.value = false
    }
  }

  const handleTranslateMessage = async (msg: ChatMessage, idx: number) => {
    if (!msg.content.trim() || messageTranslatingIndex.value !== null) return
    const epoch = ++messageTranslationEpoch
    translationSource.value = { message: msg, content: msg.content, sessionId: getSessionId(), workspaceId: getWorkspaceId(), target: getTarget() }
    messageTranslatingIndex.value = idx
    translationDialogTitle.value = `${t('chat.dialog.translationTitle')} · ${getTarget() || 'zh-CN'}`
    translationResult.value = ''
    try {
      const translated = await translateText(msg.content, getTarget())
      if (epoch !== messageTranslationEpoch || !translationSourceIsCurrent()) return
      translationResult.value = translated
      translationDialogVisible.value = true
    } catch (error) {
      if (epoch === messageTranslationEpoch && translationSourceIsCurrent()) {
        console.warn('[ChatPanel] failed to translate message:', error)
        ElMessage.error(t('chat.translation.failed'))
      }
    } finally {
      if (epoch === messageTranslationEpoch) messageTranslatingIndex.value = null
    }
  }

  const applyTranslationToInput = () => {
    if (!translationResult.value || !translationSourceIsCurrent()) return
    inputText.value = inputText.value.trim()
      ? `${inputText.value.trim()}\n${translationResult.value}`
      : translationResult.value
    translationDialogVisible.value = false
  }

  watch(inputText, () => { composerRevision += 1 }, { flush: 'sync' })
  watch(() => [getSessionId(), getWorkspaceId(), getTarget()], () => {
    composerTranslationEpoch += 1
    messageTranslationEpoch += 1
    composerTranslating.value = false
    messageTranslatingIndex.value = null
    translationSource.value = null
    translationResult.value = ''
    translationDialogVisible.value = false
  }, { flush: 'sync' })
  watch(() => getMessages().map((message) => [message, message.content]), () => {
    if (translationSource.value && !translationSourceIsCurrent()) {
      messageTranslationEpoch += 1
      messageTranslatingIndex.value = null
      translationSource.value = null
      translationResult.value = ''
      translationDialogVisible.value = false
    }
  }, { flush: 'sync' })

  const cancelPendingTranslations = () => {
    composerTranslationEpoch += 1
    messageTranslationEpoch += 1
  }

  return {
    translationDialogVisible,
    translationResult,
    translationDialogTitle,
    composerTranslating,
    messageTranslatingIndex,
    translationSource,
    translateComposerInput,
    handleTranslateMessage,
    applyTranslationToInput,
    cancelPendingTranslations,
  }
}
