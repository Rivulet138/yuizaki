import { onActivated, onBeforeUnmount, onDeactivated, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { useWorkspaceStore } from '@/stores/workspaceStore'
import { systemClient } from '@/api/client'
import { t } from '@/i18n'
import { describeFailure } from '@/shared/errors/describe-error'

export function useInfrastructureApiSnapshots(workspaceStore: ReturnType<typeof useWorkspaceStore>) {
  const systemStatus = ref<Record<string, unknown> | null>(null)
  const databaseStats = ref<Record<string, unknown> | null>(null)
  const statistics = ref<Record<string, unknown> | null>(null)
  const models = ref<Record<string, unknown> | null>(null)
  const effectivePreset = ref<Record<string, unknown> | null>(null)
  const apiGapError = ref('')
  const apiGapLoading = ref(false)
  const statsUpdating = ref(false)
  const apiGapLoaded = ref(false)
  const apiCollapseNames = ref<string[]>([])
  const exportingKind = ref<'json' | 'csv' | null>(null)

  let panelActive = true
  let activationSequence = 0
  let apiSnapshotRequested = false
  let apiSnapshotSequence = 0

  const loadApiGaps = async () => {
    if (!panelActive) return
    apiSnapshotRequested = true
    const sequence = ++apiSnapshotSequence
    const workspaceId = workspaceStore.activeWorkspace.id
    apiGapError.value = ''
    apiGapLoading.value = true
    effectivePreset.value = null
    const results = await Promise.allSettled([
      systemClient.systemStatus(), systemClient.databaseStats(),
      systemClient.statistics(workspaceId), systemClient.models(), systemClient.effectivePreset(workspaceId),
    ])
    if (!panelActive || sequence !== apiSnapshotSequence || workspaceId !== workspaceStore.activeWorkspace.id) return
    const targets = [systemStatus, databaseStats, statistics, models, effectivePreset]
    const labels = ['system/status', 'database/stats', 'statistics', 'models', 'effective preset']
    const errors: string[] = []
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') targets[index].value = result.value
      else {
        targets[index].value = null
        errors.push(labels[index] + ': ' + describeFailure(result.reason, t('infrastructure.apiSnapshotFailed')))
      }
    })
    apiGapError.value = errors.join(' · ')
    apiGapLoaded.value = true
    apiGapLoading.value = false
  }

  watch(() => workspaceStore.activeWorkspace.id, () => {
    effectivePreset.value = null
    if (panelActive && apiSnapshotRequested) void loadApiGaps()
  })

  const downloadExport = async (kind: 'json' | 'csv') => {
    apiGapError.value = ''
    exportingKind.value = kind
    try {
      const blob = await systemClient.exportData(kind, undefined, workspaceStore.activeWorkspace.id)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `yuizaki-export.${kind}`
      anchor.click()
      URL.revokeObjectURL(url)
      ElMessage.success(t('infrastructure.exportedFile', { kind: kind.toUpperCase() }))
    } catch (error) {
      apiGapError.value = describeFailure(error, t('infrastructure.exportFailed'))
      ElMessage.error(apiGapError.value)
    } finally {
      exportingKind.value = null
    }
  }

  const updateStats = async () => {
    if (!panelActive || apiGapLoading.value || statsUpdating.value) return
    const activation = activationSequence
    const workspaceId = workspaceStore.activeWorkspace.id
    const isCurrent = () => panelActive && activation === activationSequence && workspaceId === workspaceStore.activeWorkspace.id
    apiGapError.value = ''
    statsUpdating.value = true
    try {
      await systemClient.updateStatistics()
      if (!isCurrent()) return
      await loadApiGaps()
      if (!isCurrent()) return
      ElMessage.success(t('infrastructure.statsUpdated'))
    } catch (error) {
      if (!isCurrent()) return
      apiGapError.value = describeFailure(error, t('infrastructure.statsUpdateFailed'))
      ElMessage.error(apiGapError.value)
    } finally {
      if (activation === activationSequence) statsUpdating.value = false
    }
  }

  const invalidateApiSnapshot = () => {
    panelActive = false
    activationSequence += 1
    apiSnapshotSequence += 1
    apiGapLoading.value = false
    statsUpdating.value = false
  }

  onDeactivated(invalidateApiSnapshot)
  onActivated(() => {
    if (panelActive) return
    panelActive = true
    if (apiSnapshotRequested) void loadApiGaps()
  })
  onBeforeUnmount(invalidateApiSnapshot)

  return {
    systemStatus,
    databaseStats,
    statistics,
    models,
    effectivePreset,
    apiGapError,
    apiGapLoading,
    statsUpdating,
    apiGapLoaded,
    apiCollapseNames,
    exportingKind,
    loadApiGaps,
    downloadExport,
    updateStats,
  }
}
