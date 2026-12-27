import type { t as translate } from '@/i18n'
import type { Ref } from 'vue'
import { settingsClient, type SettingsMutationResponse, type SettingsResponse } from '@/api/clients/settings-client'
import { describeFailure } from '@/shared/errors/describe-error'
import { parseSettingInput, settingValueAt } from '../settingsDraft'

type SettingsPatch = Record<string, unknown>
type KeyOperation = 'read' | 'write' | 'reset' | 'rollback' | ''
type SettingValueMode = 'json' | 'string'

interface SettingsKeyOperationState {
  lookupKey: Ref<string>
  lookupResult: Ref<string>
  setKey: Ref<string>
  setValueJson: Ref<string>
  setValueMode: Ref<SettingValueMode>
  deleteKey: Ref<string>
  operation: Ref<KeyOperation>
  error: Ref<string>
  settings: Ref<SettingsResponse | null>
  pendingSavePatch: Ref<SettingsPatch | null>
  failedSavePatch: Ref<SettingsPatch | null>
}

interface SettingsKeyOperationDependencies<TDraft> {
  state: SettingsKeyOperationState
  beginMutation: () => Promise<boolean>
  finishMutation: () => void
  captureFormDraft: () => TDraft
  refreshSettingsPreservingDraft: (before: TDraft, updatedKey?: string) => Promise<void>
  recordSettingsSaved: (result: SettingsMutationResponse) => void
  isSensitiveDeleting: (key: string) => boolean
  setSensitiveDeleting: (key: string, deleting: boolean) => void
  stripPatchPath: (patch: SettingsPatch | null, fieldPath: string) => SettingsPatch | null
  publishCredentialDeletion: (key: string) => void
  translate: typeof translate
  confirmDelete: (key: string) => Promise<void>
  notifySuccess: (message: string) => void
}

const sensitiveSettingKeys = new Set([
  'llm.api_key',
  'llm.vision_api_key',
  'tts.api_key',
  'asr.api_key',
  'memory.qdrant_api_key',
])

export function useSettingsKeyOperations<TDraft>(deps: SettingsKeyOperationDependencies<TDraft>) {
  const state = deps.state
  const t = deps.translate
  let mutationAcquired = false

  const finishOperation = () => {
    if (mutationAcquired) deps.finishMutation()
    mutationAcquired = false
    state.operation.value = ''
  }

  async function readSettingKey() {
    const key = state.lookupKey.value.trim()
    if (!key || state.operation.value) return
    state.operation.value = 'read'
    state.error.value = ''
    state.lookupResult.value = ''
    try {
      const result = await settingsClient.getSetting(key)
      if (key === state.lookupKey.value.trim()) state.lookupResult.value = JSON.stringify(result, null, 2)
    } catch (error) {
      state.error.value = describeFailure(error, t('common.error.unknown'))
    } finally {
      finishOperation()
    }
  }

  async function writeSettingKey() {
    const key = state.setKey.value.trim()
    if (!key || state.operation.value) return
    state.error.value = ''
    let value: unknown
    try {
      value = parseSettingInput(state.setValueJson.value, state.setValueMode.value, settingValueAt(state.settings.value, key))
    } catch (error) {
      state.error.value = t(error instanceof SyntaxError ? 'settings.key.invalidJson' : 'settings.key.invalidType')
      return
    }
    state.operation.value = 'write'
    try {
      mutationAcquired = await deps.beginMutation()
      if (!mutationAcquired) {
        state.error.value = t('settings.messages.saveFailed')
        return
      }
      const before = deps.captureFormDraft()
      const result = await settingsClient.setSetting(key, value)
      await deps.refreshSettingsPreservingDraft(before, key)
      deps.recordSettingsSaved(result)
      deps.notifySuccess(t('settings.messages.settingWritten'))
    } catch (error) {
      state.error.value = describeFailure(error, t('common.error.unknown'))
    } finally {
      finishOperation()
    }
  }

  async function resetSettingKey() {
    const key = state.deleteKey.value.trim()
    if (!key || state.operation.value) return
    state.operation.value = 'reset'
    state.error.value = ''
    try {
      await deps.confirmDelete(key)
    } catch {
      finishOperation()
      return
    }
    const sensitive = sensitiveSettingKeys.has(key)
    if (sensitive && deps.isSensitiveDeleting(key)) {
      state.error.value = t('settings.status.saving')
      finishOperation()
      return
    }
    if (sensitive) {
      deps.setSensitiveDeleting(key, true)
      state.pendingSavePatch.value = deps.stripPatchPath(state.pendingSavePatch.value, key)
      state.failedSavePatch.value = deps.stripPatchPath(state.failedSavePatch.value, key)
    }
    try {
      mutationAcquired = await deps.beginMutation()
      if (!mutationAcquired) {
        state.error.value = t('settings.messages.saveFailed')
        return
      }
      const before = deps.captureFormDraft()
      const result = await settingsClient.deleteSetting(key)
      if (sensitive) deps.publishCredentialDeletion(key)
      await deps.refreshSettingsPreservingDraft(before, key)
      deps.recordSettingsSaved(result)
      deps.notifySuccess(t('settings.messages.settingReset'))
      if (state.deleteKey.value.trim() === key) state.deleteKey.value = ''
    } catch (error) {
      state.error.value = describeFailure(error, t('common.error.unknown'))
    } finally {
      finishOperation()
      if (sensitive) deps.setSensitiveDeleting(key, false)
    }
  }

  return { readSettingKey, writeSettingKey, resetSettingKey }
}
