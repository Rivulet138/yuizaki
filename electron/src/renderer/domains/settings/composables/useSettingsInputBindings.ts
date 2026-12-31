import { ElMessage } from 'element-plus'
import { t } from '@/i18n'
import { useInputBindingsStore } from '@/state/inputBindingsStore'
import { describeFailure } from '@/shared/errors/describe-error'
import { findKeyboardBindingConflicts, keyboardEventToAccelerator, normalizeKeyboardAccelerator, type InputBindingSettingsPatch, type KeyboardShortcutAction, type MouseSideButton } from '@/../shared/input-bindings'

export function useSettingsInputBindings() {
  const inputBindingsStore = useInputBindingsStore()
  const inputBindingState = inputBindingsStore.state

  const updateDesktopInputBindings = async (patch: InputBindingSettingsPatch) => {
    try {
      await inputBindingsStore.update(patch)
    } catch (error) {
      ElMessage.error(describeFailure(error, t('settingsPanel.message.desktopShortcutSaveFailed')))
    }
  }

  const setPushToTalkEnabled = (value: string | number | boolean) => {
    void updateDesktopInputBindings({ pushToTalk: { enabled: Boolean(value) } })
  }

  const setBrowserShortcutsEnabled = (value: string | number | boolean) => {
    try {
      inputBindingsStore.setBrowserShortcutsEnabled(Boolean(value))
    } catch (error) {
      ElMessage.error(describeFailure(error, t('settingsPanel.message.desktopShortcutSaveFailed')))
    }
  }

  const setPushToTalkMouseButton = (value: unknown) => {
    const mouseButton: MouseSideButton = Number(value) === 4 ? 4 : 5
    void updateDesktopInputBindings({ pushToTalk: { mouseButton } })
  }

  const captureKeyboardBinding = (action: KeyboardShortcutAction, event: KeyboardEvent) => {
    if (event.key === 'Escape') return
    const accelerator = keyboardEventToAccelerator(event, Boolean(inputBindingState.browserFallback))
    if (!accelerator) {
      ElMessage.warning(t('settingsPanel.message.shortcutNeedsModifier'))
      return
    }
    void setKeyboardBinding(action, accelerator)
  }

  const clearKeyboardBinding = (action: KeyboardShortcutAction) => {
    void updateDesktopInputBindings({ keyboard: { [action]: '' } })
  }

  const setKeyboardBinding = async (action: KeyboardShortcutAction, value: string) => {
    const accelerator = normalizeKeyboardAccelerator(value)
    if (value.trim() && !accelerator) {
      ElMessage.warning(t('settingsPanel.message.shortcutInvalid'))
      return
    }
    if (!inputBindingState.browserFallback && accelerator && !accelerator.includes('+') && !accelerator.startsWith('F')) {
      ElMessage.warning(t('settingsPanel.message.shortcutNeedsModifierOrFunctionKey'))
      return
    }
    const keyboard = { ...inputBindingState.settings.keyboard, [action]: accelerator }
    const conflicts = findKeyboardBindingConflicts(keyboard)
    if (conflicts.length) {
      ElMessage.warning(t('settingsPanel.message.shortcutDuplicate', { actions: conflicts[0].actions.join('、') }))
      return
    }
    await updateDesktopInputBindings({ keyboard: { [action]: accelerator } })
  }

  const retryDesktopInputBindings = () => {
    void inputBindingsStore.load()
  }

  const resetDesktopInputBindings = async () => {
    try {
      await inputBindingsStore.reset()
      ElMessage.success(t('settingsPanel.message.desktopInputReset'))
    } catch (error) {
      ElMessage.error(describeFailure(error, t('settingsPanel.message.desktopInputResetFailed')))
    }
  }

  return {
    inputBindingsStore,
    inputBindingState,
    setPushToTalkEnabled,
    setBrowserShortcutsEnabled,
    setPushToTalkMouseButton,
    captureKeyboardBinding,
    clearKeyboardBinding,
    setKeyboardBinding,
    retryDesktopInputBindings,
    resetDesktopInputBindings,
  }
}
