import { computed, type Component, type ComputedRef, type Ref } from 'vue'
import { FolderOpened, FullScreen, Headset, MagicStick, Microphone, RefreshRight, Search } from '@element-plus/icons-vue'
import type { ChatOptions } from '@/../shared/types'

export type ComposerToolId =
  | 'attach'
  | 'quickPhrases'
  | 'expandInput'
  | 'voiceInput'
  | 'webSearch'
  | 'translate'
  | 'voiceStatus'

export interface ComposerToolDefinition {
  id: ComposerToolId
  label: string
  icon: Component
  title?: string
  active?: boolean
  disabled?: boolean
  run: () => void | Promise<void>
}

export const primaryComposerToolOrder: ComposerToolId[] = [
  'attach',
  'quickPhrases',
  'expandInput',
  'voiceInput',
  'webSearch',
  'translate',
  'voiceStatus',
]

interface ComposerToolRegistryOptions {
  t: (key: string) => string
  inputText: Ref<string>
  isRecording: Ref<boolean>
  isConnected: Ref<boolean>
  chatOptions: Pick<ChatOptions, 'web_search_enabled'>
  webSearchLabel: Ref<string>
  composerTranslating: Ref<boolean>
  toolsExpanded: Ref<boolean>
  triggerFilePicker: () => void | Promise<void>
  openQuickPhrases: () => void | Promise<void>
  openExpandedComposer: () => void | Promise<void>
  toggleMic: () => void | Promise<void>
  toggleWebSearch: () => void | Promise<void>
  translateComposerInput: () => void | Promise<void>
}

export const useComposerToolRegistry = (options: ComposerToolRegistryOptions): {
  composerToolRegistry: ComputedRef<Record<ComposerToolId, ComposerToolDefinition>>
  visibleComposerTools: ComputedRef<ComposerToolDefinition[]>
} => {
  const composerToolRegistry = computed<Record<ComposerToolId, ComposerToolDefinition>>(() => ({
    attach: {
      id: 'attach',
      label: options.t('chat.tool.attach'),
      title: options.t('chat.attachment.supported'),
      icon: FolderOpened,
      run: options.triggerFilePicker,
    },
    quickPhrases: {
      id: 'quickPhrases',
      label: options.t('chat.tool.quickPhrases'),
      icon: MagicStick,
      run: options.openQuickPhrases,
    },
    expandInput: {
      id: 'expandInput',
      label: options.t('chat.tool.expandInput'),
      icon: FullScreen,
      run: options.openExpandedComposer,
    },
    voiceInput: {
      id: 'voiceInput',
      label: options.isRecording.value ? options.t('chat.tool.endRecording') : options.t('chat.tool.voiceInput'),
      icon: Microphone,
      active: options.isRecording.value,
      disabled: !options.isConnected.value,
      run: options.toggleMic,
    },
    webSearch: {
      id: 'webSearch',
      label: options.t('chat.tool.webSearch'),
      title: options.webSearchLabel.value,
      icon: Search,
      active: options.chatOptions.web_search_enabled,
      run: options.toggleWebSearch,
    },
    translate: {
      id: 'translate',
      label: options.t('chat.tool.translateInput'),
      icon: RefreshRight,
      disabled: !options.inputText.value.trim() || options.composerTranslating.value,
      run: options.translateComposerInput,
    },
    voiceStatus: {
      id: 'voiceStatus',
      label: options.toolsExpanded.value ? options.t('chat.tool.collapseVoiceStatus') : options.t('chat.tool.voiceStatus'),
      icon: Headset,
      active: options.toolsExpanded.value,
      run: () => { options.toolsExpanded.value = !options.toolsExpanded.value },
    },
  }))
  const visibleComposerTools = computed(() => primaryComposerToolOrder
    .map((id) => composerToolRegistry.value[id])
    .filter((tool): tool is ComposerToolDefinition => Boolean(tool)))
  return { composerToolRegistry, visibleComposerTools }
}
