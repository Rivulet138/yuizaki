import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { t } from '@/i18n'
import { resourceClient } from '@/api/clients/resource-client'
import type { ManagedModelResourceId, ModelResourceStatusPayload, StorageCategoryId, StorageStatusPayload } from '@/../shared/resource-manager'
import { describeFailure } from '@/shared/errors/describe-error'
import { normalizeResourceStatus, normalizeStorageStatus } from '../resourceStatus'
import { formatStorageBytes, storageCategoryLabel } from '../resourcePresentation'
import { buildResourceDownloadOptions, getCancellableResourceIds, getRequiredResourceIds, type ResourceDownloadOption } from '../resourceProjections'
import { useResourceProgressPolling } from './useResourceProgressPolling'
import { useSettingsResourceActions } from './useSettingsResourceActions'

type AlertType = 'success' | 'warning' | 'info' | 'error'
type StorageCleanupTarget = Exclude<StorageCategoryId, 'visual_frames'>

type SettingsResourcesOptions = {
  isUnmounted: () => boolean
  isResourceSectionVisible: () => boolean
  getTtsProvider: () => string
}

export function useSettingsResources({ isUnmounted, isResourceSectionVisible, getTtsProvider }: SettingsResourcesOptions) {
  const resourceStatus = ref<ModelResourceStatusPayload | null>(null)
  const resourceLoading = ref(false)
  const resourceActionKey = ref('')
  const resourceMessage = ref('')
  const resourceMessageType = ref<AlertType>('info')
  const selectedResourceIds = ref<ManagedModelResourceId[]>([])
  const activeResourceIds = ref<ManagedModelResourceId[]>([])
  const resourceCancelLoading = ref(false)
  let resourceStatusVersion = 0
  const cancellingResourceIds = ref<ManagedModelResourceId[]>([])
  let resourceStateUncertain = false
  const RESOURCE_PROGRESS_POLL_INTERVAL_MS = 1000
  const storageStatus = ref<StorageStatusPayload | null>(null)
  const storageLoading = ref(false)
  const storageActionKey = ref('')

  const resourceView = computed(() => normalizeResourceStatus(resourceStatus.value))
  const activeDownloadProgress = computed(() => resourceView.value?.activeDownloads ?? [])
  const resourceProgressPolling = useResourceProgressPolling({
    intervalMs: RESOURCE_PROGRESS_POLL_INTERVAL_MS,
    isVisible: isResourceSectionVisible,
    isUnmounted: isUnmounted,
    getStatusVersion: () => resourceStatusVersion,
    hasResourceAction: () => Boolean(resourceActionKey.value),
    hasUncertainState: () => resourceStateUncertain,
    hasCancellationPending: () => cancellingResourceIds.value.length > 0,
    activeDownloads: () => activeDownloadProgress.value,
    progress: () => resourceClient.progress(),
    fetchStatus: () => resourceClient.status(),
    applyStatus: (status) => {
      resourceStatus.value = normalizeResourceStatus(status)
      resourceStateUncertain = false
      settleResourceCancellation()
    },
    updateProgress: (downloads) => {
      if (resourceStatus.value) resourceStatus.value = { ...resourceStatus.value, activeDownloads: downloads }
    },
    onStopped: (message) => {
      resourceMessage.value = message
      resourceMessageType.value = 'warning'
    },
    describeFailure,
    stoppedMessage: t('settings.resource.pollStopped'),
  })
  const pollResourceStatus = resourceProgressPolling.poll
  const stopResourceProgressPolling = resourceProgressPolling.stop
  const syncResourceProgressPolling = resourceProgressPolling.sync
  const cancellableResourceIds = computed<ManagedModelResourceId[]>(() => getCancellableResourceIds(activeResourceIds.value, activeDownloadProgress.value))
  const resourceDownloadOptions = computed<ResourceDownloadOption[]>(() => buildResourceDownloadOptions(resourceView.value, t))

  const selectRequiredResources = (status: ModelResourceStatusPayload | null): void => {
    selectedResourceIds.value = getRequiredResourceIds(status, selectedResourceIds.value)
  }


  const settleResourceCancellation = () => {
    if (!cancellingResourceIds.value.length || resourceStateUncertain) return
    const active = new Set([...activeResourceIds.value, ...activeDownloadProgress.value.map((item) => item.resourceId)])
    if (cancellingResourceIds.value.some((id) => active.has(id))) return
    resourceMessage.value = t('settings.resource.cancelFinished')
    resourceMessageType.value = 'info'
    cancellingResourceIds.value = []
  }

  const loadResourceStatus = async () => {
    resourceLoading.value = true
    const version = ++resourceStatusVersion
    try {
      const status = await resourceClient.status()
      if (isUnmounted() || version !== resourceStatusVersion) return
      resourceStatus.value = normalizeResourceStatus(status)
      resourceStateUncertain = false
      settleResourceCancellation()
      selectRequiredResources(resourceStatus.value)
      syncResourceProgressPolling()
    } catch (error) {
      if (isUnmounted() || version !== resourceStatusVersion) return
      const message = describeFailure(error, t('settings.resource.statusFailed'))
      resourceMessage.value = message
      resourceMessageType.value = 'error'
      ElMessage.error(message)
    } finally {
      resourceLoading.value = false
    }
  }


  const {
    runResourceCommand,
    cancelActiveResourceDownloads,
    prepareResource,
    importSoulxReference,
    removeModelResource,
    prepareResourcesForSettingsPatch,
    downloadSelectedResources,
  } = useSettingsResourceActions({
    state: {
      resourceActionKey,
      resourceStatus,
      resourceMessage,
      resourceMessageType,
      selectedResourceIds,
      activeResourceIds,
      cancellingResourceIds,
      resourceCancelLoading,
      resourceDownloadOptions,
      cancellableResourceIds,
      activeDownloadProgress,
    },
    getStatusVersion: () => resourceStatusVersion,
    bumpStatusVersion: () => ++resourceStatusVersion,
    isUnmounted: isUnmounted,
    isStateUncertain: () => resourceStateUncertain,
    setStateUncertain: (value) => { resourceStateUncertain = value },
    getTtsProvider: getTtsProvider,
    syncProgressPolling: syncResourceProgressPolling,
    settleCancellation: settleResourceCancellation,
    loadResourceStatus,
    translate: t,
    notify: {
      warning: (message) => ElMessage.warning(message),
      info: (message) => ElMessage.info(message),
      success: (message) => ElMessage.success(message),
      error: (message) => ElMessage.error(message),
    },
    confirmRemoval: (message, title, options) => ElMessageBox.confirm(message, title, options),
    describeFailure,
    formatBytes: formatStorageBytes,
  })


  const loadStorageStatus = async () => {
    storageLoading.value = true
    try {
      storageStatus.value = normalizeStorageStatus(await resourceClient.storageStatus())
    } catch (error) {
      storageStatus.value = null
      ElMessage.error(describeFailure(error, t('settings.storage.loadFailed')))
    } finally {
      storageLoading.value = false
    }
  }

  const refreshResourcePanel = async () => {
    await Promise.all([loadResourceStatus(), loadStorageStatus()])
  }

  const cleanupStorage = async (targets: StorageCleanupTarget[]) => {
    if (!storageStatus.value || !targets.length) return
    const selected = storageStatus.value.categories.filter((item) => targets.includes(item.id as StorageCleanupTarget))
    const selectedFiles = selected.reduce((sum, item) => sum + item.files, 0)
    const selectedBytes = selected.reduce((sum, item) => sum + item.bytes, 0)
    const selectedLabels = selected.map((item) => storageCategoryLabel(item.id, t)).join(' / ')
    try {
      await ElMessageBox.confirm(
        `${selectedLabels} · ${selectedFiles} ${t('settings.storage.files')} · ${formatStorageBytes(selectedBytes)}`,
        t('settings.storage.confirmTitle'),
        {
          confirmButtonText: t('settings.storage.confirm'),
          cancelButtonText: t('common.cancel'),
          type: 'warning',
        },
      )
    } catch {
      return
    }

    storageActionKey.value = targets.length > 1 ? 'all' : targets[0]
    try {
      const result = await resourceClient.cleanupStorage(targets)
      storageStatus.value = normalizeStorageStatus(result.status)
      if (result.failed_files > 0) {
        ElMessage.warning(t('settings.storage.partial', { count: result.failed_files }))
      } else {
        ElMessage.success(t('settings.storage.cleaned', {
          files: result.deleted_files,
          size: formatStorageBytes(result.reclaimed_bytes),
        }))
      }
    } catch (error) {
      ElMessage.error(describeFailure(error, t('settings.storage.cleanFailed')))
    } finally {
      storageActionKey.value = ''
    }
  }

  const cleanupAllStorage = async () => {
    const targets = (storageStatus.value?.categories || [])
      .filter((item) => item.action === 'delete_files' && item.files > 0)
      .map((item) => item.id as StorageCleanupTarget)
    await cleanupStorage(targets)
  }

  return {
    resourceStatus,
    resourceLoading,
    resourceActionKey,
    resourceMessage,
    resourceMessageType,
    selectedResourceIds,
    activeResourceIds,
    resourceCancelLoading,
    cancellingResourceIds,
    storageStatus,
    storageLoading,
    storageActionKey,
    resourceView,
    activeDownloadProgress,
    pollResourceStatus,
    stopResourceProgressPolling,
    syncResourceProgressPolling,
    cancellableResourceIds,
    resourceDownloadOptions,
    settleResourceCancellation,
    loadResourceStatus,
    runResourceCommand,
    cancelActiveResourceDownloads,
    prepareResource,
    importSoulxReference,
    removeModelResource,
    prepareResourcesForSettingsPatch,
    downloadSelectedResources,
    loadStorageStatus,
    refreshResourcePanel,
    cleanupStorage,
    cleanupAllStorage,
  }
}
