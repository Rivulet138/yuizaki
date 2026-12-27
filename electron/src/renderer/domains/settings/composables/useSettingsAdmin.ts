import { ElMessage, ElMessageBox } from 'element-plus'
import { ref, watch } from 'vue'
import { settingsClient } from '@/api/clients/settings-client'
import { t } from '@/i18n'
import { describeFailure } from '@/shared/errors/describe-error'
import type { SettingsState } from '@/state/settingsStore'
import { isPlainRecord } from '../resourceStatus'
import { createSettingsAdminActions, type SettingsAdminActionsOptions } from '../settings-admin-operations'
import { settingValueAt } from '../settingsDraft'
import { settingsSaveState as saveQueue } from '../settingsSaveState'
import type { useSettingsCredentials } from './useSettingsCredentials'
import type { useSettingsDomain } from './useSettingsDomain'
import { useSettingsKeyOperations } from './useSettingsKeyOperations'
import type { useSettingsSave } from './useSettingsSave'

type SettingsPatch = Record<string, unknown>
type SettingsAdminDependencies = Pick<ReturnType<typeof useSettingsDomain>, 'settings' | 'settingsRequest' | 'loadSettings'>
  & Pick<ReturnType<typeof useSettingsSave>, 'saveOwner' |
    'captureFormDraft' | 'hydratePreservingDraft' | 'beginSettingsMutation' | 'finishSettingsMutation'>
  & Pick<ReturnType<typeof useSettingsCredentials>, 'isCredentialKey' | 'isSensitiveDeleting' |
    'setSensitiveDeleting' | 'removeQueuedCredential' | 'publishCredentialDeletion'>
  & Pick<SettingsAdminActionsOptions<unknown>, 'recordSettingsSaved' | 'refreshRuntimeApplication'>
  & {
    storeState: SettingsState
    isSystemSectionVisible: () => boolean
  }

export function useSettingsAdmin(deps: SettingsAdminDependencies) {
  const {
    settings, settingsRequest, loadSettings, storeState, saveOwner,
    captureFormDraft, hydratePreservingDraft, beginSettingsMutation, finishSettingsMutation,
    recordSettingsSaved, refreshRuntimeApplication, isSystemSectionVisible, isCredentialKey, isSensitiveDeleting,
    setSensitiveDeleting, removeQueuedCredential, publishCredentialDeletion,
  } = deps

  const adminCollapseNames = ref<string[]>([])
  const settingsMetadata = ref<Record<string, unknown> | null>(null)
  const settingsHistory = ref<Record<string, unknown>[]>([])
  const rollbackSteps = ref(1)
  const deleteKey = ref('')
  const lookupKey = ref('')
  const lookupResult = ref('')
  const setKey = ref('')
  const setValueJson = ref('')
  const setValueMode = ref<'json' | 'string'>('json')
  const keyOperation = ref<'read' | 'write' | 'reset' | 'rollback' | ''>('')
  const keyError = ref('')

  const refreshSettingsPreservingDraft = async (before: ReturnType<typeof captureFormDraft>, updatedKey?: string) => {
    const normalized = await loadSettings()
    if (!normalized) throw new Error([t('settings.messages.readbackFailed'), settingsRequest.error].filter(Boolean).join(' '))
    for (const [section, values] of Object.entries(normalized)) {
      const target = storeState[section as keyof typeof storeState]
      if (target && typeof target === 'object' && isPlainRecord(values)) Object.assign(target, values)
    }
    const submitted = updatedKey
      ? updatedKey.split('.').reduceRight<unknown>((value, part) => ({ [part]: value }), settingValueAt(normalized, updatedKey)) as SettingsPatch
      : {}
    saveQueue.completion.value = { status: 'ok', normalizedSettings: normalized, submitted, owner: saveOwner }
    hydratePreservingDraft(before, normalized, submitted, true)
    await loadSettingsAdmin()
  }

  const { loadSettingsAdmin, rollbackSettings, clearSettingsHistory } = createSettingsAdminActions({
    client: settingsClient,
    metadata: settingsMetadata,
    history: settingsHistory,
    rollbackSteps,
    keyOperation,
    keyError,
    beginMutation: beginSettingsMutation,
    finishMutation: finishSettingsMutation,
    captureDraft: captureFormDraft,
    refreshSettingsPreservingDraft,
    recordSettingsSaved,
    refreshRuntimeApplication,
    describeFailure,
    translate: t,
  })

  const { readSettingKey, writeSettingKey, resetSettingKey } = useSettingsKeyOperations({
    state: {
      lookupKey,
      lookupResult,
      setKey,
      setValueJson,
      setValueMode,
      deleteKey,
      operation: keyOperation,
      error: keyError,
      settings,
    },
    beginMutation: beginSettingsMutation,
    finishMutation: finishSettingsMutation,
    captureFormDraft,
    refreshSettingsPreservingDraft,
    recordSettingsSaved,
    isCredentialKey,
    isSensitiveDeleting,
    setSensitiveDeleting,
    removeQueuedCredential,
    publishCredentialDeletion,
    translate: t,
    confirmDelete: async (key) => {
      await ElMessageBox.confirm(
        t('settings.confirm.deleteKeyMessage', { key }),
        t('settings.confirm.deleteKeyTitle'),
        { confirmButtonText: t('common.delete'), cancelButtonText: t('common.cancel'), type: 'warning' },
      )
    },
    notifySuccess: (message) => ElMessage.success(message),
  })

  watch(lookupKey, () => { lookupResult.value = '' })
  watch([lookupKey, setKey, setValueJson, setValueMode, deleteKey], () => { keyError.value = '' })

  watch(adminCollapseNames, (names) => {
    if (isSystemSectionVisible() && names.includes('metadata')) void loadSettingsAdmin()
  })

  return {
    adminCollapseNames, settingsMetadata, settingsHistory, rollbackSteps,
    lookupKey, lookupResult, setKey, setValueJson, setValueMode, deleteKey, keyOperation, keyError,
    loadSettingsAdmin, rollbackSettings, clearSettingsHistory, readSettingKey, writeSettingKey, resetSettingKey,
  }
}
