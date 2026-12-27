import { computed, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { memoryClient, type MemoryDocListOptions, type MemoryMaintenancePolicyPayload, type MemoryMaintenancePreview } from '@/api/clients/memory-client'
import type { useWorkspaceStore } from '@/stores/workspaceStore'
import { t } from '@/i18n'
import { describeFailure } from '@/shared/errors/describe-error'
import type { MemoryMaintenancePolicy } from '../components/memory-panel-types'
import { memoryDeletionNote } from '../memory-feedback'

interface MemoryMaintenanceOptions {
  workspaceStore: Pick<ReturnType<typeof useWorkspaceStore>, 'activeWorkspace' | 'updateWorkspaceContext'>
  scopedDocOptions: () => MemoryDocListOptions
  isDisposed: () => boolean
  isDeletionBusy: () => boolean
  confirmPermanentDeletion: (message: string, title: string) => Promise<void>
  invalidateReads: () => void
  reportMemoryDeletion: (result: unknown, authorityMessage: string) => void
  refreshAfterDeletion: () => Promise<void>
}

export function useMemoryMaintenance({
  workspaceStore,
  scopedDocOptions,
  isDisposed,
  isDeletionBusy,
  confirmPermanentDeletion,
  invalidateReads,
  reportMemoryDeletion,
  refreshAfterDeletion,
}: MemoryMaintenanceOptions) {
  const maintenancePreview = ref<MemoryMaintenancePreview | null>(null)
  const maintenancePreviewPolicyKey = ref('')
  const maintenancePreviewLoading = ref(false)
  const maintenanceApplyLoading = ref(false)
  const maintenanceSaving = ref(false)
  const readMaintenancePolicy = (): MemoryMaintenancePolicy => {
    const policy = workspaceStore.activeWorkspace.context.memoryPolicy
    return {
      workingRetentionDays: policy?.workingRetentionDays ?? 14,
      lowQualityThreshold: policy?.lowQualityThreshold ?? 0.55,
      includeStaleWorking: policy?.includeStaleWorking !== false,
      includeLowQuality: policy?.includeLowQuality !== false,
      includeExactDuplicates: policy?.includeExactDuplicates !== false,
    }
  }
  const maintenancePolicy = reactive(readMaintenancePolicy())

  const clearMaintenancePreview = () => {
    maintenancePreview.value = null
    maintenancePreviewPolicyKey.value = ''
  }
  const resetMaintenanceScope = () => {
    Object.assign(maintenancePolicy, readMaintenancePolicy())
    clearMaintenancePreview()
  }

  const maintenancePayload = (): MemoryMaintenancePolicyPayload => {
    const { scope, workspaceId, sessionId } = scopedDocOptions()
    return {
      scope,
      workspace_id: workspaceId,
      session_id: sessionId,
      working_retention_days: maintenancePolicy.workingRetentionDays,
      low_quality_threshold: maintenancePolicy.lowQualityThreshold,
      include_stale_working: maintenancePolicy.includeStaleWorking,
      include_low_quality: maintenancePolicy.includeLowQuality,
      include_exact_duplicates: maintenancePolicy.includeExactDuplicates,
    }
  }
  const maintenancePolicyKey = () => JSON.stringify(maintenancePayload())
  const maintenancePreviewMatchesPolicy = computed(() => Boolean(
    maintenancePreview.value && maintenancePreviewPolicyKey.value === maintenancePolicyKey(),
  ))

  const maintenanceReasonLabel = (reasons: string[]) => reasons.map((reason) => ({
    stale_working: t('memoryPanel.maintenanceStaleWorking'),
    low_quality: t('memoryPanel.maintenanceLowQuality'),
    exact_duplicate: t('memoryPanel.maintenanceExactDuplicate'),
  }[reason] || reason)).join(t('memoryPanel.enumerationSeparator'))

  const saveMemoryPolicy = async () => {
    if (maintenanceSaving.value) return
    maintenanceSaving.value = true
    try {
      workspaceStore.updateWorkspaceContext(workspaceStore.activeWorkspace.id, {
        memoryPolicy: { ...maintenancePolicy },
      })
      ElMessage.success(t('memoryPanel.maintenanceSaved'))
    } finally {
      maintenanceSaving.value = false
    }
  }

  const previewMemoryMaintenance = async () => {
    if (maintenancePreviewLoading.value || maintenanceApplyLoading.value) return
    maintenancePreviewLoading.value = true
    try {
      const payload = maintenancePayload()
      const key = JSON.stringify(payload)
      const result = await memoryClient.previewMaintenance(payload)
      if (key !== maintenancePolicyKey()) return
      maintenancePreview.value = result
      maintenancePreviewPolicyKey.value = key
    } catch (error) {
      ElMessage.error(describeFailure(error, t('memoryPanel.maintenancePreviewFailed')))
    } finally {
      maintenancePreviewLoading.value = false
    }
  }

  const applyMemoryMaintenance = async () => {
    if (maintenanceApplyLoading.value || isDeletionBusy()) return
    if (!maintenancePreviewMatchesPolicy.value) {
      ElMessage.warning(t('memoryPanel.maintenancePolicyChanged'))
      return
    }
    const payload = maintenancePayload()
    const policyKey = maintenancePolicyKey()
    const previewToken = maintenancePreview.value?.preview_token
    if (!previewToken) {
      ElMessage.warning(t('memoryPanel.maintenancePreviewStale'))
      return
    }
    try {
      await confirmPermanentDeletion(
        t('memoryPanel.maintenanceDeleteConfirmMessage', { count: maintenancePreview.value?.summary.delete_count ?? 0 }) + ' · ' + memoryDeletionNote(),
        t('memoryPanel.maintenanceDeleteConfirmTitle'),
      )
    } catch {
      return
    }
    if (isDisposed() || policyKey !== maintenancePolicyKey() || previewToken !== maintenancePreview.value?.preview_token) return
    maintenanceApplyLoading.value = true
    invalidateReads()
    try {
      const result = await memoryClient.applyMaintenance({
        ...payload,
        preview_token: previewToken,
        confirmation: 'PERMANENT_DELETE',
      })
      reportMemoryDeletion(result, t('memoryPanel.maintenanceDeleted', { count: result.changed_count }))
      clearMaintenancePreview()
      await refreshAfterDeletion()
      try {
        const nextPayload = maintenancePayload()
        const nextKey = JSON.stringify(nextPayload)
        const preview = await memoryClient.previewMaintenance(nextPayload)
        if (nextKey === maintenancePolicyKey()) {
          maintenancePreview.value = preview
          maintenancePreviewPolicyKey.value = nextKey
        }
      } catch {
        clearMaintenancePreview()
        ElMessage.warning(t('memoryPanel.maintenanceRefreshFailed'))
      }
    } catch (error) {
      ElMessage.error(describeFailure(error, t('memoryPanel.maintenanceApplyFailed')))
    } finally {
      maintenanceApplyLoading.value = false
    }
  }

  const maintenanceBindings = computed(() => ({
    maintenancePolicy,
    maintenancePreview: maintenancePreview.value,
    maintenancePreviewMatchesPolicy: maintenancePreviewMatchesPolicy.value,
    maintenanceSaving: maintenanceSaving.value,
    maintenancePreviewLoading: maintenancePreviewLoading.value,
    maintenanceApplyLoading: maintenanceApplyLoading.value,
    maintenanceReasonLabel,
    onSaveMaintenance: saveMemoryPolicy,
    onPreviewMaintenance: previewMemoryMaintenance,
    onApplyMaintenance: applyMemoryMaintenance,
    onUpdateMaintenance: (patch: Partial<MemoryMaintenancePolicy>) => Object.assign(maintenancePolicy, patch),
  }))

  return { maintenanceBindings, resetMaintenanceScope }
}
