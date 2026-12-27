import { computed, onBeforeUnmount, watch, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { t } from '@/i18n'
import { useSettingsStore } from '@/state/settingsStore'
import type { SettingsMutationResponse, SettingsResponse } from '@/api/clients/settings-client'
import type { useSettingsDomain } from './useSettingsDomain'
import type { LlmProfile } from '../llmProfile'
import type { LlmProviderPreset } from '../llmProviders'
import { isPlainRecord } from '../resourceStatus'
import { restoreLaterSettingsDraft, snapshotSettingsDraft, unsentSettingsDraft } from '../settingsDraft'
import { settingsSaveState as saveQueue, settingsPatchFields, selectSettingsFields, acknowledgeSettingsFailures, type SettingsFieldTokens } from '../settingsSaveState'

type SettingsPatch = Record<string, unknown>
type SettingsDraftForm = SettingsPatch & { llm: SettingsPatch }
type SettingsSaveDependencies = Pick<ReturnType<typeof useSettingsDomain>,
  'settings' | 'patchSettings' | 'updateRequest'> & {
  form: SettingsDraftForm
  llmProfiles: Record<string, LlmProfile>
  llmProviderPreset: Ref<LlmProviderPreset>
  localSettingsReadbackFailed: Ref<boolean>
  isUnmounted: () => boolean
  hydrateForm: (source: SettingsResponse) => void
  stripDeletingSensitiveKeys: (patch: SettingsPatch | null) => SettingsPatch | null
  recordSettingsSaved: (result: SettingsMutationResponse) => void
  prepareResourcesForSettingsPatch: (patch: SettingsPatch) => unknown
  clearDeletedCredentialDraft: (key: string) => void
}

// The queue remains application-scoped. Receipts and hydration belong to this view.
export const useSettingsSave = (deps: SettingsSaveDependencies) => {
  const { form, llmProfiles, llmProviderPreset, settings, patchSettings, updateRequest,
    localSettingsReadbackFailed, hydrateForm, stripDeletingSensitiveKeys,
    recordSettingsSaved, prepareResourcesForSettingsPatch, clearDeletedCredentialDraft } = deps
  const settingsStore = useSettingsStore()
  const SAVE_DEBOUNCE_MS = 350
  const SAVE_MAX_WAIT_MS = 1000
  const saveOwner = Symbol('settings-panel')
  let saveErrorId: symbol | null = null
  const pendingSavePatch = saveQueue.pending
  const failedSavePatch = saveQueue.failed
  const settingsReadbackFailed = saveQueue.readbackFailed
  const deletingSensitiveKeys = saveQueue.deletingKeys
  const saveInFlight = saveQueue.inFlight
  const mergePatch = (base: SettingsPatch, patch: SettingsPatch): SettingsPatch => {
    const merged: SettingsPatch = { ...base }
    for (const [key, value] of Object.entries(patch)) {
      const existing = merged[key]
      merged[key] = isPlainRecord(existing) && isPlainRecord(value)
        ? mergePatch(existing, value)
        : value
    }
    return merged
  }
  const saveError = computed(() => [...saveQueue.failureScopes.value.values()].reverse()
    .find(failure => failure.owner === saveOwner)?.error || updateRequest.error)
  const saveSending = computed(() => updateRequest.loading || saveInFlight.value)
  const saveBusy = computed(() => saveSending.value || Boolean(pendingSavePatch.value))
  const notifySaveIdle = () => {
    if (saveInFlight.value || pendingSavePatch.value) return
    const resolvers = saveQueue.idleResolvers
    saveQueue.idleResolvers = []
    resolvers.forEach((resolve) => resolve(true))
  }

  const waitForSaveIdle = async () => {
    if (!saveInFlight.value && !pendingSavePatch.value) return
    await new Promise<boolean>((resolve) => saveQueue.idleResolvers.push(resolve))
  }

  const promoteFailedSavePatch = () => {
    if (!failedSavePatch.value) return
    pendingSavePatch.value = pendingSavePatch.value
      ? mergePatch(failedSavePatch.value, pendingSavePatch.value)
      : failedSavePatch.value
    saveQueue.pendingFields = new Map([...saveQueue.failedFields, ...saveQueue.pendingFields])
    saveQueue.failedFields.clear()
    failedSavePatch.value = null
  }

  const queueSavePatch = (patch: SettingsPatch) => {
    patch = stripDeletingSensitiveKeys(patch) || {}
    if (!Object.keys(patch).length) return
    promoteFailedSavePatch()
    pendingSavePatch.value = stripDeletingSensitiveKeys(pendingSavePatch.value)
    pendingSavePatch.value = pendingSavePatch.value
      ? mergePatch(pendingSavePatch.value, patch)
      : patch
    for (const [path] of settingsPatchFields(patch)) {
      const token = Symbol('settings-field')
      saveQueue.pendingFields.set(path, token)
      draftReceipts.set(path, { token, value: JSON.stringify(draftFieldValue(path)) })
      laterDraftFields.delete(path)
    }
  }

  const captureFormDraft = () => snapshotSettingsDraft({ form, profiles: llmProfiles, provider: llmProviderPreset.value })
  const initialDraft = captureFormDraft()
  let hydratedDraft: ReturnType<typeof captureFormDraft> | null = null
  let reconcilingDraft = false
  const draftReceipts = new Map<string, { token: symbol; value: string | undefined }>()
  const laterDraftFields = new Set<string>()
  const draftFieldValue = (path: string): unknown => {
    const parts = JSON.parse(path) as string[]
    let value: unknown = form
    if (parts[0] === 'llm' && parts[1] === 'profiles') {
      value = llmProfiles
      parts.splice(0, 2)
    }
    for (const part of parts) value = isPlainRecord(value) ? value[part] : undefined
    return value
  }

  // Invalidate receipts synchronously: editing away and back still creates a new draft.
  watch([form, llmProfiles], () => {
    if (reconcilingDraft) return
    for (const [path, receipt] of draftReceipts) {
      if (JSON.stringify(draftFieldValue(path)) === receipt.value) continue
      draftReceipts.delete(path)
      laterDraftFields.add(path)
    }
  }, { deep: true, flush: 'sync' })

  const acknowledgedSubmission = (patch: SettingsPatch, fields: SettingsFieldTokens): SettingsPatch =>
    selectSettingsFields(patch, (path) => {
      const receipt = draftReceipts.get(path)
      return Boolean(receipt && receipt.token === fields.get(path))
    })

  const finishSubmission = (fields: SettingsFieldTokens, recoveries: Set<symbol>) => {
    for (const [path, token] of fields) {
      if (draftReceipts.get(path)?.token === token) draftReceipts.delete(path)
    }
    if (saveErrorId && recoveries.has(saveErrorId)) {
      updateRequest.reset()
      saveErrorId = null
    }
  }

  // A queued patch may have been superseded by local typing before it is sent.
  // Only fields still equal to that submitted value acknowledge this view's draft.
  const acknowledgedDraftFields = (draft: SettingsPatch, submitted: SettingsPatch): SettingsPatch => {
    const acknowledged: SettingsPatch = {}
    for (const [key, value] of Object.entries(submitted)) {
      if (isPlainRecord(value) && isPlainRecord(draft[key])) {
        const nested = acknowledgedDraftFields(draft[key], value)
        if (Object.keys(nested).length) acknowledged[key] = nested
      } else if (JSON.stringify(draft[key]) === JSON.stringify(value)) acknowledged[key] = value
    }
    return acknowledged
  }

  const hydratePreservingDraft = (before: ReturnType<typeof captureFormDraft>, source = settings.value, submitted: SettingsPatch = {}, explicitMutation = false) => {
    if (!source || deps.isUnmounted()) return
    reconcilingDraft = true
    try {
      const current = captureFormDraft()
      const hydratedBefore = hydratedDraft
      const sharedDraft = mergePatch(saveQueue.active.value || {}, mergePatch(failedSavePatch.value || {}, pendingSavePatch.value || {}))
      if (!hydratedBefore) {
        // Seed a new view with the shared draft, then preserve input typed during its GET.
        // Later acknowledgements must still normalize these inherited values.
        hydrateForm(mergePatch(source as unknown as SettingsPatch, sharedDraft) as unknown as SettingsResponse)
        hydratedDraft = captureFormDraft()
        for (const [path] of settingsPatchFields(sharedDraft)) {
          const token = saveQueue.pendingFields.get(path) || saveQueue.failedFields.get(path) || saveQueue.activeFields.get(path)
          if (token) draftReceipts.set(path, { token, value: JSON.stringify(draftFieldValue(path)) })
        }
        restoreLaterSettingsDraft(form, initialDraft.form, current.form)
        restoreLaterSettingsDraft(llmProfiles, initialDraft.profiles, current.profiles)
        if (before.provider !== current.provider) llmProviderPreset.value = current.provider
        return
      }
      const submittedDraft = { ...before.form, llm: { ...before.form.llm, profiles: before.profiles } }
      const acknowledged = explicitMutation ? submitted : acknowledgedDraftFields(submittedDraft, submitted)
      const unsent = unsentSettingsDraft(hydratedBefore.form, before.form, acknowledged)
      hydrateForm(source)
      hydratedDraft = captureFormDraft()
      if (explicitMutation) {
        for (const [path] of settingsPatchFields(submitted)) {
          laterDraftFields.delete(path)
          draftReceipts.delete(path)
        }
      }
      const currentFields = { ...current.form, llm: { ...current.form.llm, profiles: current.profiles } }
      const later = selectSettingsFields(currentFields, (path) => laterDraftFields.has(path))
      const queued = mergePatch(mergePatch(unsent, sharedDraft), later)
      restoreLaterSettingsDraft(form, before.form, current.form, queued)
      const unsentProfiles = hydratedBefore ? unsentSettingsDraft(hydratedBefore.profiles, before.profiles, isPlainRecord(acknowledged.llm) && isPlainRecord(acknowledged.llm.profiles) ? acknowledged.llm.profiles : {}) : {}
      const queuedProfiles = isPlainRecord(queued.llm) && isPlainRecord(queued.llm.profiles) ? queued.llm.profiles : {}
      restoreLaterSettingsDraft(llmProfiles, before.profiles, current.profiles, mergePatch(unsentProfiles, queuedProfiles))
      if (before.provider !== current.provider || (hydratedBefore && hydratedBefore.provider !== before.provider && !(isPlainRecord(submitted.llm) && 'provider' in submitted.llm)) || (isPlainRecord(queued.llm) && 'provider' in queued.llm)) {
        llmProviderPreset.value = current.provider
      }
    } finally {
      reconcilingDraft = false
    }
  }
  const savePatch = async (patch: SettingsPatch, fields: SettingsFieldTokens) => {
    const before = captureFormDraft()
    const result = await patchSettings(patch)
    settingsReadbackFailed.value = localSettingsReadbackFailed.value
    if (result) {
      const normalized = result.normalizedSettings
      for (const [section, values] of Object.entries(normalized)) {
        const target = settingsStore.state[section as keyof typeof settingsStore.state]
        if (target && typeof target === 'object' && values && typeof values === 'object') {
          Object.assign(target, values)
        }
      }
      const recoveries = acknowledgeSettingsFailures(settingsPatchFields(patch).map(([path]) => path))
      saveQueue.active.value = null
      saveQueue.completion.value = { ...result, submitted: patch, owner: saveOwner, fields, recoveredFailures: recoveries }
      if (!deps.isUnmounted()) {
        hydratePreservingDraft(before, normalized, acknowledgedSubmission(patch, fields))
        recordSettingsSaved(result)
        void prepareResourcesForSettingsPatch(patch)
      }
      finishSubmission(fields, recoveries)
    } else {
      saveErrorId = Symbol('settings-save-failure')
      saveQueue.failureScopes.value = new Map([...saveQueue.failureScopes.value, [saveErrorId, { owner: saveOwner, fields: new Set(settingsPatchFields(patch).map(([path]) => path)), error: updateRequest.error || t('settings.messages.saveFailed') }]])
      ElMessage.error(t(settingsReadbackFailed.value ? 'settings.messages.readbackFailed' : 'settings.messages.saveFailed'))
    }
    return result
  }

  const parkFailedSavePatch = (patch: SettingsPatch | null, fields: SettingsFieldTokens) => {
    if (!patch) return
    const queuedAfterFailure = pendingSavePatch.value
    pendingSavePatch.value = null
    failedSavePatch.value = queuedAfterFailure
      ? mergePatch(patch, queuedAfterFailure)
      : patch
    saveQueue.failedFields = new Map([...fields, ...saveQueue.pendingFields])
    saveQueue.pendingFields = new Map()
  }

  const drainSaveQueue = async () => {
    if (saveInFlight.value || saveQueue.adminInFlight) return
    if (saveQueue.timeout) clearTimeout(saveQueue.timeout)
    saveQueue.timeout = null
    saveQueue.queuedAt = null
    if (!pendingSavePatch.value) return
    saveInFlight.value = true
    let activePatch: SettingsPatch | null = null
    let activeFields: SettingsFieldTokens = new Map()
    try {
      while (pendingSavePatch.value) {
        activePatch = pendingSavePatch.value
        const paths = new Set(settingsPatchFields(activePatch).map(([path]) => path))
        activeFields = new Map([...saveQueue.pendingFields].filter(([path]) => paths.has(path)))
        saveQueue.pendingFields = new Map()
        saveQueue.active.value = activePatch
        saveQueue.activeFields = activeFields
        pendingSavePatch.value = null
        const result = await savePatch(activePatch, activeFields)
        if (!result) {
          saveQueue.failures += 1
          parkFailedSavePatch(activePatch, activeFields)
          break
        }
        activePatch = null
      }
    } catch (error) {
      console.error('[Settings Save Queue]:', error)
      saveQueue.failures += 1
      parkFailedSavePatch(activePatch, activeFields)
      ElMessage.error(t('settings.messages.saveFailed'))
    } finally {
      saveInFlight.value = false
      saveQueue.active.value = null
      saveQueue.activeFields = new Map()
      notifySaveIdle()
    }
  }

  const debouncedSave = (patch: SettingsPatch) => {
    if (deps.isUnmounted()) return
    if (saveQueue.timeout) clearTimeout(saveQueue.timeout)
    saveQueue.timeout = null
    queueSavePatch(patch)
    if (!pendingSavePatch.value || saveInFlight.value) return
    saveQueue.queuedAt ??= Date.now()
    const delay = Math.min(SAVE_DEBOUNCE_MS, Math.max(0, SAVE_MAX_WAIT_MS - (Date.now() - saveQueue.queuedAt)))
    saveQueue.timeout = setTimeout(() => {
      saveQueue.timeout = null
      void drainSaveQueue()
    }, delay)
  }

  const retryFailedSave = () => {
    if (!failedSavePatch.value || saveBusy.value) return
    promoteFailedSavePatch()
    void drainSaveQueue()
  }
  const flushPendingSave = async () => {
    if (saveQueue.adminInFlight) await new Promise<void>((resolve) => saveQueue.adminResolvers.push(resolve))
    const failureCountBeforeFlush = saveQueue.failures
    if (saveQueue.timeout) {
      clearTimeout(saveQueue.timeout)
      saveQueue.timeout = null
    }
    promoteFailedSavePatch()
    void drainSaveQueue()
    await waitForSaveIdle()
    return saveQueue.failures === failureCountBeforeFlush && !failedSavePatch.value
  }

  const beginSettingsMutation = async () => {
    for (;;) {
      if (!(await flushPendingSave()) || deps.isUnmounted()) return false
      // Another waiter may have acquired the mutation slot during the flush.
      if (saveQueue.adminInFlight || saveInFlight.value || pendingSavePatch.value) continue
      saveQueue.adminInFlight = true
      return true
    }
  }

  const finishSettingsMutation = () => {
    saveQueue.adminInFlight = false
    const resolvers = saveQueue.adminResolvers
    saveQueue.adminResolvers = []
    resolvers.forEach((resolve) => resolve())
    if (pendingSavePatch.value) void drainSaveQueue()
  }
  watch(saveQueue.completion, (result) => {
    if (!result || deps.isUnmounted() || result.owner === saveOwner) return
    const before = captureFormDraft()
    settings.value = result.normalizedSettings
    hydratePreservingDraft(before, result.normalizedSettings, acknowledgedSubmission(result.submitted, result.fields || new Map()))
    finishSubmission(result.fields || new Map(), result.recoveredFailures || new Set())
    for (const key of result.deletedKeys || []) clearDeletedCredentialDraft(key)
    recordSettingsSaved(result)
  }, { flush: 'sync' })
  onBeforeUnmount(() => {
    if (saveQueue.timeout) {
      clearTimeout(saveQueue.timeout)
      saveQueue.timeout = null
    }
    promoteFailedSavePatch()
    if (pendingSavePatch.value) {
      void drainSaveQueue()
    }
  })

  return {
    saveOwner,
    pendingSavePatch,
    failedSavePatch,
    settingsReadbackFailed,
    deletingSensitiveKeys,
    saveInFlight,
    saveError,
    saveSending,
    saveBusy,
    captureFormDraft,
    hydratePreservingDraft,
    debouncedSave,
    retryFailedSave,
    flushPendingSave,
    beginSettingsMutation,
    finishSettingsMutation,
    notifySaveIdle,
    waitForSaveIdle,
    finishSubmission,
  }
}
