import { ElMessage } from 'element-plus'
import type { Ref } from 'vue'
import { settingsClient } from '@/api/clients/settings-client'
import { t } from '@/i18n'
import { describeFailure } from '@/shared/errors/describe-error'
import type { SettingsState } from '@/state/settingsStore'
import type { LlmProfile } from '../llmProfile'
import { isPlainRecord } from '../resourceStatus'
import { snapshotSettingsDraft } from '../settingsDraft'
import { acknowledgeSettingsFailures, settingsSaveState as saveQueue } from '../settingsSaveState'
import type { useSettingsDomain } from './useSettingsDomain'
import type { createSettingsForm } from './useSettingsForm'
import type { useSettingsSave } from './useSettingsSave'

type SettingsPatch = Record<string, unknown>
type CredentialKey = 'llm.api_key' | 'llm.vision_api_key' | 'tts.api_key' | 'asr.api_key' | 'memory.qdrant_api_key'

type SettingsCredentialDependencies = Pick<ReturnType<typeof useSettingsDomain>, 'settings'>
  & Pick<ReturnType<typeof useSettingsSave>, 'saveOwner' | 'deletingSensitiveKeys' | 'pendingSavePatch' |
    'failedSavePatch' | 'beginSettingsMutation' | 'finishSettingsMutation' | 'finishSubmission' |
    'debouncedSave' | 'flushPendingSave'>
  & {
    storeState: SettingsState
    form: ReturnType<typeof createSettingsForm>
    llmProfiles: Record<string, LlmProfile>
    storedKeys: Record<CredentialKey, Ref<boolean>>
  }

const clearSettingValue = (target: unknown, key: string) => {
  const [section, field] = key.split('.', 2)
  if (!section || !field || !target || typeof target !== 'object') return
  const sectionValue = (target as Record<string, unknown>)[section]
  if (sectionValue && typeof sectionValue === 'object') {
    ;(sectionValue as Record<string, unknown>)[field] = ''
  }
}

const stripPatchPath = (patch: SettingsPatch | null, fieldPath: string, prefix = ''): SettingsPatch | null => {
  if (!patch) return null
  const next: SettingsPatch = {}
  for (const [key, value] of Object.entries(patch)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (path === fieldPath) continue
    if (isPlainRecord(value)) {
      const child = stripPatchPath(value, fieldPath, path)
      if (child && Object.keys(child).length) next[key] = child
      continue
    }
    next[key] = value
  }
  return Object.keys(next).length ? next : null
}

export function useSettingsCredentials(deps: SettingsCredentialDependencies) {
  const {
    storeState, form, llmProfiles, storedKeys, settings, saveOwner, deletingSensitiveKeys, pendingSavePatch,
    failedSavePatch, beginSettingsMutation, finishSettingsMutation, finishSubmission, debouncedSave, flushPendingSave,
  } = deps

  const stripDeletingSensitiveKeys = (patch: SettingsPatch | null): SettingsPatch | null => {
    let next = patch
    for (const key of deletingSensitiveKeys.value) {
      next = stripPatchPath(next, key)
    }
    return next
  }

  const setSensitiveDeleting = (key: string, deleting: boolean) => {
    const next = new Set(deletingSensitiveKeys.value)
    if (deleting) next.add(key)
    else next.delete(key)
    deletingSensitiveKeys.value = next
  }

  const isCredentialKey = (key: string): key is CredentialKey => Object.hasOwn(storedKeys, key)

  const isSensitiveDeleting = (key: string) => deletingSensitiveKeys.value.has(key)

  const clearDeletedCredentialDraft = (key: string) => {
    clearSettingValue(form, key)
    if (isCredentialKey(key)) storedKeys[key].value = false
    if (key === 'llm.api_key') {
      const activeProfile = llmProfiles[form.llm.profile_id]
      if (activeProfile) activeProfile.api_key = ''
    }
  }

  const publishCredentialDeletion = (key: string) => {
    const normalized = snapshotSettingsDraft(settings.value || storeState)
    clearSettingValue(normalized, key)
    if (key === 'llm.api_key') {
      const activeProfile = normalized.llm.profiles?.[form.llm.profile_id]
      if (activeProfile) activeProfile.api_key = ''
    }
    const recoveredFailures = acknowledgeSettingsFailures([JSON.stringify(key.split('.'))])
    saveQueue.completion.value = { status: 'ok', normalizedSettings: normalized, submitted: {}, owner: saveOwner, deletedKeys: [key], recoveredFailures }
    finishSubmission(new Map(), recoveredFailures)
  }

  const removeQueuedCredential = (key: string) => {
    pendingSavePatch.value = stripPatchPath(pendingSavePatch.value, key)
    failedSavePatch.value = stripPatchPath(failedSavePatch.value, key)
  }

  const clearCredential = async (key: CredentialKey) => {
    if (isSensitiveDeleting(key)) return
    const isLlmApiKey = key === 'llm.api_key'
    setSensitiveDeleting(key, true)
    removeQueuedCredential(key)
    let acquired = false
    try {
      acquired = await beginSettingsMutation()
      if (!acquired) return
      if (isLlmApiKey) await settingsClient.deleteSetting(`llm.profiles.${form.llm.profile_id}.api_key`)
      await settingsClient.deleteSetting(key)
      publishCredentialDeletion(key)
      clearDeletedCredentialDraft(key)
      clearSettingValue(storeState, key)
      clearSettingValue(settings.value, key)
      removeQueuedCredential(key)
      if (isLlmApiKey) {
        // The DELETE endpoint removes the vault value. Persist the scrubbed profile
        // as well because legacy settings documents can still contain nested keys.
        finishSettingsMutation()
        acquired = false
        debouncedSave({
          llm: {
            api_key: '',
            profiles: { [form.llm.profile_id]: { api_key: '' } },
          },
        })
        if (!(await flushPendingSave())) throw new Error(t('settings.messages.saveFailed'))
      }
      ElMessage.success(t(isLlmApiKey ? 'settings.llm.apiKeyCleared' : 'settings.apiKeyCleared'))
    } catch (error) {
      ElMessage.error(describeFailure(error, t('common.error.unknown')))
    } finally {
      if (acquired) finishSettingsMutation()
      setSensitiveDeleting(key, false)
    }
  }

  return {
    isCredentialKey, isSensitiveDeleting, setSensitiveDeleting, removeQueuedCredential,
    stripDeletingSensitiveKeys, clearDeletedCredentialDraft, publishCredentialDeletion, clearCredential,
  }
}
