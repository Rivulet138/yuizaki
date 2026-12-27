import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useComposerToolRegistry } from './useComposerToolRegistry'

const createRegistry = () => {
  const inputText = ref('')
  const isRecording = ref(false)
  const isConnected = ref(true)
  const chatOptions = { web_search_enabled: false as boolean }
  const webSearchLabel = ref('Disabled')
  const composerTranslating = ref(false)
  const toolsExpanded = ref(false)
  const actions = {
    triggerFilePicker: vi.fn(),
    openQuickPhrases: vi.fn(),
    openExpandedComposer: vi.fn(),
    toggleMic: vi.fn(),
    toggleWebSearch: vi.fn(),
    translateComposerInput: vi.fn(),
  }
  return {
    ...useComposerToolRegistry({
      t: (key) => key, inputText, isRecording, isConnected, chatOptions, webSearchLabel,
      composerTranslating, toolsExpanded, ...actions,
    }),
    inputText, isRecording, isConnected, chatOptions, webSearchLabel, composerTranslating, toolsExpanded, actions,
  }
}

describe('useComposerToolRegistry', () => {
  it('keeps the primary order and reflects current control state', () => {
    const registry = createRegistry()
    expect(registry.visibleComposerTools.value.map(tool => tool.id)).toEqual([
      'attach', 'quickPhrases', 'expandInput', 'voiceInput', 'webSearch', 'translate', 'voiceStatus',
    ])
    expect(registry.visibleComposerTools.value.find(tool => tool.id === 'voiceInput')).toMatchObject({ active: false, disabled: false })
    expect(registry.visibleComposerTools.value.find(tool => tool.id === 'translate')).toMatchObject({ disabled: true })
    registry.inputText.value = 'hello'
    registry.isRecording.value = true
    registry.isConnected.value = false
    expect(registry.visibleComposerTools.value.find(tool => tool.id === 'voiceInput')).toMatchObject({ active: true, disabled: true })
    expect(registry.visibleComposerTools.value.find(tool => tool.id === 'translate')).toMatchObject({ disabled: false })
  })

  it('routes tool execution to injected callbacks', () => {
    const registry = createRegistry()
    registry.visibleComposerTools.value.forEach(tool => tool.run())
    expect(registry.actions.triggerFilePicker).toHaveBeenCalledOnce()
    expect(registry.actions.openQuickPhrases).toHaveBeenCalledOnce()
    expect(registry.actions.openExpandedComposer).toHaveBeenCalledOnce()
    expect(registry.actions.toggleMic).toHaveBeenCalledOnce()
    expect(registry.actions.toggleWebSearch).toHaveBeenCalledOnce()
    expect(registry.actions.translateComposerInput).toHaveBeenCalledOnce()
    expect(registry.toolsExpanded.value).toBe(true)
  })
})
