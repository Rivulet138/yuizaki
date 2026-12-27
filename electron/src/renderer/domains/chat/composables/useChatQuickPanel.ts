import { computed, nextTick, reactive, ref, watch, type Component, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Delete, FolderOpened, MagicStick, Microphone, Plus, RefreshRight } from '@element-plus/icons-vue'
import { useI18n } from '@/i18n'
import type { ChatOptions } from '@/../shared/types'

type QuickPhraseIconKey = 'camera' | 'refresh' | 'voice' | 'magic'
type QuickPanelMode = 'slash' | 'mention'
type QuickPhrase = { id: string; label: string; text: string; iconKey?: QuickPhraseIconKey }
type QuickPanelItem = {
  id: string
  label: string
  description?: string
  icon: Component
  disabled?: boolean
  current?: boolean
  run: () => void | Promise<void>
}

type QuickPanelOptions = {
  inputText: Ref<string>
  isComposing: Ref<boolean>
  chatOptions: Pick<ChatOptions, 'model'>
  getDefaultModel: () => string
  modelOptions: Ref<string[]>
  connected: Ref<boolean>
  isCreatingSession: Ref<boolean>
  hasConversationContent: Ref<boolean>
  refreshModelOptions: (force?: boolean) => Promise<void>
  createSession: () => Promise<void>
  clearConversation: () => Promise<void>
  triggerFilePicker: () => void
  toggleMic: () => void | Promise<void>
  scrollToBottom: () => unknown
}

export function useChatQuickPanel({
  inputText, isComposing, chatOptions, getDefaultModel, modelOptions, connected,
  isCreatingSession, hasConversationContent, refreshModelOptions,
  createSession, clearConversation, triggerFilePicker, toggleMic, scrollToBottom,
}: QuickPanelOptions) {
  const { t } = useI18n()
  const quickPhraseDialogVisible = ref(false)
  const quickPhraseDraft = reactive({ label: '', text: '' })
  const quickPanel = reactive({ visible: false, mode: 'slash' as QuickPanelMode, query: '', selectedIndex: 0 })
  const quickPhraseIconKeys = new Set<QuickPhraseIconKey>(['camera', 'refresh', 'voice', 'magic'])
  const defaultQuickPhrases = computed<QuickPhrase[]>(() => [
    { id: 'summarize-material', label: t('chatPanel.panel.quickSummarizeLabel'), text: t('chatPanel.panel.quickSummarizeText'), iconKey: 'magic' },
    { id: 'continue-context', label: t('chatPanel.panel.quickContinueLabel'), text: t('chatPanel.panel.quickContinueText'), iconKey: 'refresh' },
    { id: 'voice-brief', label: t('chatPanel.panel.quickVoiceLabel'), text: t('chatPanel.panel.quickVoiceText'), iconKey: 'voice' },
    { id: 'break-down', label: t('chatPanel.panel.quickBreakdownLabel'), text: t('chatPanel.panel.quickBreakdownText'), iconKey: 'magic' },
  ])
  const storageKey = 'yuizaki.chat.quickPhrases'
  const loadQuickPhrases = (): QuickPhrase[] => {
    if (typeof window === 'undefined') return defaultQuickPhrases.value.map((item) => ({ ...item }))
    try {
      const raw = window.localStorage.getItem(storageKey)
      if (!raw) return defaultQuickPhrases.value.map((item) => ({ ...item }))
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return defaultQuickPhrases.value.map((item) => ({ ...item }))
      const phrases = parsed
        .filter((item): item is QuickPhrase => Boolean(item && typeof item.label === 'string' && typeof item.text === 'string'))
        .map((item) => {
          const iconKey = typeof item.iconKey === 'string' && quickPhraseIconKeys.has(item.iconKey as QuickPhraseIconKey)
            ? item.iconKey as QuickPhraseIconKey
            : 'magic'
          return {
            id: item.id || `phrase_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            label: item.label,
            text: item.text,
            iconKey,
          }
        })
      return phrases.length ? phrases : defaultQuickPhrases.value.map((item) => ({ ...item }))
    } catch {
      return defaultQuickPhrases.value.map((item) => ({ ...item }))
    }
  }
  const quickPhrases = ref<QuickPhrase[]>(loadQuickPhrases())
  const quickPhraseIcon = (iconKey?: QuickPhraseIconKey) => {
    if (iconKey === 'camera') return FolderOpened
    if (iconKey === 'refresh') return RefreshRight
    if (iconKey === 'voice') return Microphone
    return MagicStick
  }
  const applyQuickPhrase = (text: string) => {
    inputText.value = inputText.value.trim() ? `${inputText.value.trim()}\n${text}` : text
    nextTick(() => scrollToBottom())
  }
  const persistQuickPhrases = () => {
    if (typeof window === 'undefined') return
    window.localStorage.setItem(storageKey, JSON.stringify(quickPhrases.value))
  }
  const insertQuickPhrase = (text: string) => {
    applyQuickPhrase(text)
    quickPhraseDialogVisible.value = false
  }
  const addQuickPhrase = () => {
    const label = quickPhraseDraft.label.trim()
    const text = quickPhraseDraft.text.trim()
    if (!label || !text) return
    quickPhrases.value.push({ id: `phrase_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, label, text, iconKey: 'magic' })
    quickPhraseDraft.label = ''
    quickPhraseDraft.text = ''
  }
  const removeQuickPhrase = (id: string) => {
    quickPhrases.value = quickPhrases.value.filter((phrase) => phrase.id !== id)
  }
  const resetQuickPhrases = () => {
    quickPhrases.value = defaultQuickPhrases.value.map((item) => ({ ...item }))
  }
  const closeQuickPanel = () => {
    quickPanel.visible = false
    quickPanel.query = ''
    quickPanel.selectedIndex = 0
  }
  const stripQuickPanelTrigger = () => {
    inputText.value = inputText.value.replace(/(?:^|\s)[/@][^\s/@]*$/, (match) => match.startsWith(' ') ? ' ' : '')
  }
  const openQuickPanel = (mode: QuickPanelMode, query = '') => {
    quickPanel.mode = mode
    quickPanel.query = query
    quickPanel.selectedIndex = 0
    quickPanel.visible = true
    if (mode === 'mention') void refreshModelOptions()
  }
  const syncQuickPanelFromInput = () => {
    const match = inputText.value.match(/(?:^|\s)([/@])([^\s/@]*)$/)
    if (!match) {
      if (quickPanel.visible) closeQuickPanel()
      return
    }
    openQuickPanel(match[1] === '@' ? 'mention' : 'slash', match[2] || '')
  }
  const applyQuickPanelPhrase = (text: string) => {
    stripQuickPanelTrigger()
    applyQuickPhrase(text)
    closeQuickPanel()
  }
  const selectQuickPanelModel = (model: string) => {
    stripQuickPanelTrigger()
    chatOptions.model = model
    closeQuickPanel()
    ElMessage.success(model ? t('chat.model.selected', { model }) : t('chat.model.reset'))
  }
  const slashPanelItems = computed<QuickPanelItem[]>(() => [
    ...quickPhrases.value.map((phrase) => ({
      id: `phrase:${phrase.id}`, label: phrase.label, description: phrase.text,
      icon: quickPhraseIcon(phrase.iconKey), run: () => applyQuickPanelPhrase(phrase.text),
    })),
    { id: 'command:newTopic', label: t('chat.quickPanel.newTopic'), description: isCreatingSession.value ? t('chat.quickPanel.creatingSession') : t('chat.quickPanel.cleanSession'), icon: Plus, disabled: isCreatingSession.value, run: () => { void createSession() } },
    { id: 'command:attach', label: t('chat.tool.attach'), description: t('chat.quickPanel.addContext'), icon: FolderOpened, run: triggerFilePicker },
    { id: 'command:managePhrases', label: t('chat.quickPanel.managePhrases'), description: t('chat.quickPanel.managePhrasesHint'), icon: MagicStick, run: () => { quickPhraseDialogVisible.value = true } },
    { id: 'command:clear', label: t('chat.quickPanel.clearMessages'), description: t('chat.quickPanel.clearMessagesHint'), icon: Delete, disabled: !hasConversationContent.value, run: () => { void clearConversation() } },
    { id: 'command:voice', label: t('chat.tool.voiceInput'), description: connected.value ? t('chat.quickPanel.voiceHint') : t('chat.quickPanel.voiceUnavailable'), icon: Microphone, disabled: !connected.value, run: toggleMic },
  ])
  const modelPanelItems = computed<QuickPanelItem[]>(() => {
    const models = Array.from(new Set(['', getDefaultModel(), chatOptions.model, ...modelOptions.value].filter((model): model is string => typeof model === 'string')))
    return models.map((model) => ({
      id: `model:${model || 'default'}`, label: model || t('chat.model.default'),
      description: model ? t('chat.model.useSelected') : t('chat.model.followDefault'),
      icon: MagicStick, current: model === chatOptions.model || (!model && !chatOptions.model),
      run: () => selectQuickPanelModel(model),
    }))
  })
  const quickPanelItems = computed(() => {
    const source = quickPanel.mode === 'mention' ? modelPanelItems.value : slashPanelItems.value
    const query = quickPanel.query.trim().toLowerCase()
    if (!query) return source
    return source.filter((item) => item.label.toLowerCase().includes(query) || (item.description?.toLowerCase() || '').includes(query))
  })
  const quickPanelTitle = computed(() => quickPanel.mode === 'mention' ? t('chat.quickPanel.selectModel') : t('chat.quickPanel.title'))
  const quickPanelEmptyText = computed(() => quickPanel.mode === 'mention' ? t('chat.quickPanel.noModels') : t('chat.quickPanel.noItems'))
  const runQuickPanelItem = (item: QuickPanelItem) => {
    if (item.disabled) return
    stripQuickPanelTrigger()
    closeQuickPanel()
    void item.run()
  }
  const runSelectedQuickPanelItem = () => {
    const selected = quickPanelItems.value[quickPanel.selectedIndex]
    const item = selected && !selected.disabled ? selected : quickPanelItems.value.find((entry) => !entry.disabled)
    if (item) runQuickPanelItem(item)
  }
  const moveQuickPanelSelection = (delta: number) => {
    const items = quickPanelItems.value
    if (!items.length) return
    let next = quickPanel.selectedIndex
    for (let step = 0; step < items.length; step += 1) {
      next = (next + delta + items.length) % items.length
      if (!items[next]?.disabled) {
        quickPanel.selectedIndex = next
        return
      }
    }
  }
  const handleQuickPanelKeydown = (event: KeyboardEvent) => {
    if (!quickPanel.visible) return false
    if (event.key === 'ArrowDown') { event.preventDefault(); moveQuickPanelSelection(1); return true }
    if (event.key === 'ArrowUp') { event.preventDefault(); moveQuickPanelSelection(-1); return true }
    if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); runSelectedQuickPanelItem(); return true }
    if (event.key === 'Escape') { event.preventDefault(); closeQuickPanel(); return true }
    return false
  }
  watch(quickPhrases, persistQuickPhrases, { deep: true })
  watch(inputText, () => {
    if (!isComposing.value) syncQuickPanelFromInput()
  })
  watch(quickPanelItems, (items) => {
    if (!items.length) quickPanel.selectedIndex = 0
    else if (quickPanel.selectedIndex >= items.length) quickPanel.selectedIndex = Math.max(0, items.length - 1)
  })
  return {
    quickPhraseDialogVisible, quickPhraseDraft, quickPhrases, insertQuickPhrase,
    addQuickPhrase, removeQuickPhrase, resetQuickPhrases, quickPanel,
    quickPanelTitle, quickPanelEmptyText, quickPanelItems, openQuickPanel,
    closeQuickPanel, runQuickPanelItem, handleQuickPanelKeydown,
  }
}
