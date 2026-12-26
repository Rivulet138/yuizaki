import { ElMessage, ElMessageBox } from 'element-plus'
import type { Ref } from 'vue'
import { isPlainRecord } from './resourceStatus'
import type { SettingsHistoryResponse, SettingsMetadataResponse, SettingsMutationResponse } from '@/api/clients/settings-client'

type SettingsAdminMutationResult = Pick<SettingsMutationResponse, 'runtime_applied' | 'runtime_changed' | 'runtime_reload'>

type SettingsAdminClient = {
  metadata: () => Promise<SettingsMetadataResponse>
  history: () => Promise<SettingsHistoryResponse>
  rollback: (steps: number) => Promise<unknown>
  clearHistory: () => Promise<unknown>
}

export interface SettingsAdminActionsOptions<TDraft> {
  client: SettingsAdminClient
  metadata: Ref<Record<string, unknown> | null>
  history: Ref<Record<string, unknown>[]>
  rollbackSteps: Ref<number>
  keyOperation: Ref<'read' | 'write' | 'reset' | 'rollback' | ''>
  keyError: Ref<string>
  beginMutation: () => Promise<boolean>
  finishMutation: () => void
  captureDraft: () => TDraft
  refreshSettingsPreservingDraft: (before: TDraft) => Promise<void>
  recordSettingsSaved: (result: SettingsAdminMutationResult) => void
  refreshRuntimeApplication: () => Promise<void>
  describeFailure: (error: unknown, fallback: string) => string
  translate: (key: string, params?: Record<string, string | number | boolean | null | undefined>) => string
}

export const createSettingsAdminActions = <TDraft>(options: SettingsAdminActionsOptions<TDraft>) => {
  const loadSettingsAdmin = async (): Promise<void> => {
    try {
      const [metadata, history] = await Promise.all([options.client.metadata(), options.client.history()])
      options.metadata.value = metadata
      options.history.value = (history.history || []).filter(isPlainRecord)
    } catch (error) {
      options.metadata.value = null
      options.history.value = []
      console.info('[Settings] Admin metadata unavailable:', error)
    }
  }

  const rollbackSettings = async (): Promise<void> => {
    if (options.keyOperation.value) return
    options.keyOperation.value = 'rollback'
    options.keyError.value = ''
    const steps = options.rollbackSteps.value
    try {
      await ElMessageBox.confirm(
        options.translate('settings.confirm.rollbackMessage', { steps }),
        options.translate('settings.confirm.rollbackTitle'),
        {
          confirmButtonText: options.translate('common.rollback'),
          cancelButtonText: options.translate('common.cancel'),
          type: 'warning',
        },
      )
    } catch {
      options.keyOperation.value = ''
      return
    }

    let mutationAcquired = false
    try {
      mutationAcquired = await options.beginMutation()
      if (!mutationAcquired) {
        options.keyError.value = options.translate('settings.messages.saveFailed')
        return
      }
      const before = options.captureDraft()
      await options.client.rollback(steps)
      await options.refreshSettingsPreservingDraft(before)
      options.recordSettingsSaved({})
      await options.refreshRuntimeApplication()
      ElMessage.success(options.translate('settings.messages.rollbackOk'))
    } catch (error) {
      options.keyError.value = options.describeFailure(error, options.translate('common.error.unknown'))
    } finally {
      if (mutationAcquired) options.finishMutation()
      options.keyOperation.value = ''
    }
  }

  const clearSettingsHistory = async (): Promise<void> => {
    try {
      await ElMessageBox.confirm(
        options.translate('settings.confirm.clearHistoryMessage'),
        options.translate('settings.confirm.clearHistoryTitle'),
        {
          confirmButtonText: options.translate('settings.admin.clearHistory'),
          cancelButtonText: options.translate('common.cancel'),
          type: 'warning',
        },
      )
    } catch {
      return
    }

    try {
      await options.client.clearHistory()
      options.history.value = []
      ElMessage.success(options.translate('settings.messages.historyCleared'))
    } catch (error) {
      ElMessage.error(options.describeFailure(error, options.translate('common.error.unknown')))
    }
  }

  return { loadSettingsAdmin, rollbackSettings, clearSettingsHistory }
}
