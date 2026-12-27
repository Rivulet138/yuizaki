import type { t as translate } from '@/i18n'
import type { ComputedRef, Ref } from 'vue'
import type {
  ManagedModelResourceId,
  ManagedResourceMetadata,
  ModelResourceStatusPayload,
  ResourceCommandResult,
  ResourceDownloadProgress,
} from '@/../shared/resource-manager'
import { resourceClient } from '@/api/clients/resource-client'
import { describeFailure } from '@/shared/errors/describe-error'
import { formatResourceDownloadBytes } from '../resourcePresentation'
import { normalizeResourceStatus } from '../resourceStatus'
import type { ResourceDownloadOption } from '../resourceProjections'

type AlertType = 'success' | 'warning' | 'info' | 'error'
type SettingsPatch = Record<string, unknown>
type ResourceClient = typeof resourceClient

interface ResourceActionState {
  resourceActionKey: Ref<string>
  resourceStatus: Ref<ModelResourceStatusPayload | null>
  resourceMessage: Ref<string>
  resourceMessageType: Ref<AlertType>
  selectedResourceIds: Ref<ManagedModelResourceId[]>
  activeResourceIds: Ref<ManagedModelResourceId[]>
  cancellingResourceIds: Ref<ManagedModelResourceId[]>
  resourceCancelLoading: Ref<boolean>
  resourceDownloadOptions: ComputedRef<ResourceDownloadOption[]>
  cancellableResourceIds: ComputedRef<ManagedModelResourceId[]>
  activeDownloadProgress: ComputedRef<ResourceDownloadProgress[]>
}

interface ResourceActionDependencies {
  state: ResourceActionState
  client?: ResourceClient
  getStatusVersion: () => number
  bumpStatusVersion: () => number
  isUnmounted: () => boolean
  isStateUncertain: () => boolean
  setStateUncertain: (value: boolean) => void
  getTtsProvider: () => string
  syncProgressPolling: () => void
  settleCancellation: () => void
  loadResourceStatus: () => Promise<void>
  translate: typeof translate
  notify: {
    warning: (message: string) => void
    info: (message: string) => void
    success: (message: string) => void
    error: (message: string) => void
  }
  confirmRemoval: (message: string, title: string, options: {
    confirmButtonText: string
    cancelButtonText: string
    type: 'warning'
  }) => Promise<unknown>
  describeFailure: typeof describeFailure
  formatBytes: (bytes: number, label?: string) => string
}

export const useSettingsResourceActions = (deps: ResourceActionDependencies) => {
  const { state } = deps
  const client = deps.client ?? resourceClient
  const t = deps.translate

  const runResourceCommand = async (
    key: string,
    task: () => Promise<ResourceCommandResult>,
    resources: ManagedModelResourceId[] = [],
  ) => {
    if (state.resourceActionKey.value || state.activeDownloadProgress.value.length > 0 || deps.isStateUncertain() || state.cancellingResourceIds.value.length > 0) {
      deps.notify.warning(t('settingsPanel.message.resourceTaskBusy'))
      return
    }
    deps.bumpStatusVersion()
    state.resourceActionKey.value = key
    state.activeResourceIds.value = [...resources]
    state.resourceMessage.value = ''
    deps.syncProgressPolling()
    try {
      const result = await task()
      if (deps.isUnmounted()) return
      deps.setStateUncertain(false)
      deps.bumpStatusVersion()
      state.resourceStatus.value = normalizeResourceStatus(result.status)
      const incomplete = resources.filter((id) => !state.resourceDownloadOptions.value.find((item) => item.id === id)?.ready)
      const cancelled = result.errorCode === 'cancelled'
      const complete = result.success && incomplete.length === 0
      const message = !complete && !cancelled && incomplete.length
        ? result.message + ' · ' + t('settings.resource.incomplete', { items: incomplete.join(' / ') })
        : cancelled ? t('settings.resource.cancelled') : result.message
      state.resourceMessage.value = message
      state.resourceMessageType.value = complete ? 'success' : cancelled ? 'info' : 'warning'
      if (!complete && !cancelled) state.selectedResourceIds.value = [...new Set([...state.selectedResourceIds.value, ...incomplete])]
      if (cancelled) deps.notify.info(message)
      else if (complete) deps.notify.success(message)
      else deps.notify.warning(message)
    } catch (error) {
      if (deps.isUnmounted()) return
      deps.setStateUncertain(true)
      const message = deps.describeFailure(error, t('settings.resource.taskFailed'))
      state.resourceMessage.value = message
      state.resourceMessageType.value = 'error'
      deps.notify.error(message)
    } finally {
      state.resourceActionKey.value = ''
      state.activeResourceIds.value = []
      deps.settleCancellation()
      deps.syncProgressPolling()
    }
  }

  const cancelActiveResourceDownloads = async () => {
    const resources = [...state.cancellableResourceIds.value]
    if (resources.length === 0 || state.resourceCancelLoading.value) return
    state.resourceCancelLoading.value = true
    const version = deps.bumpStatusVersion()
    try {
      const result = await client.cancel(resources)
      if (deps.isUnmounted()) return
      state.cancellingResourceIds.value = [...new Set([...state.cancellingResourceIds.value, ...result.cancelled])]
      if (version === deps.getStatusVersion()) state.resourceStatus.value = normalizeResourceStatus(result.status)
      deps.setStateUncertain(true)
      const message = result.cancelled.length > 0
        ? t('settings.resource.cancelPending', { count: result.cancelled.length })
        : t('settingsPanel.message.noCancellableDownloads')
      state.resourceMessage.value = message
      state.resourceMessageType.value = result.cancelled.length > 0 ? 'warning' : 'info'
      deps.notify.info(message)
      await deps.loadResourceStatus()
      deps.syncProgressPolling()
    } catch (error) {
      state.resourceMessage.value = deps.describeFailure(error, t('settings.resource.taskFailed'))
      state.resourceMessageType.value = 'error'
      deps.notify.error(state.resourceMessage.value)
    } finally {
      state.resourceCancelLoading.value = false
    }
  }

  const prepareResource = async (resourceId: ManagedModelResourceId) => {
    switch (resourceId) {
      case 'sherpa_online':
        await runResourceCommand('sherpa-online-download', () => client.prepareSherpaOnline(), [resourceId])
        break
      case 'soulx':
        await runResourceCommand('soulx-download', () => client.prepareSoulx(), [resourceId])
        break
      case 'sherpa':
        await runResourceCommand('sherpa-download', () => client.prepareSherpa(), [resourceId])
        break
      case 'embedding':
        await runResourceCommand('embedding-prefetch', () => client.prepareEmbedding(), [resourceId])
        break
      case 'tts':
        await runResourceCommand('tts-prefetch', () => client.prepareTts(), [resourceId])
        break
    }
  }

  const importSoulxReference = () => runResourceCommand(
    'soulx-reference',
    () => client.importSoulxReference(),
  )

  const removeModelResource = async (
    resourceId: ManagedModelResourceId,
    label: string,
    metadata: ManagedResourceMetadata,
  ) => {
    if (state.resourceActionKey.value || state.activeDownloadProgress.value.length || state.cancellingResourceIds.value.length || deps.isStateUncertain()) {
      deps.notify.warning(t('settingsPanel.message.finishCurrentResourceTask'))
      return
    }
    const usage = metadata.inUseBy.length > 0
      ? t('settingsPanel.message.inUseSuffix', { list: metadata.inUseBy.join(' / ') })
      : ''
    try {
      await deps.confirmRemoval(
        `${label} · ${formatResourceDownloadBytes(metadata.downloadBytes, t('settingsPanel.resourcePerModel'))}${usage}`,
        t('settingsPanel.removeModelTitle'),
        {
          confirmButtonText: t('settingsPanel.removeModelConfirm'),
          cancelButtonText: t('common.cancel'),
          type: 'warning',
        },
      )
    } catch {
      return
    }

    if (state.resourceActionKey.value || state.activeDownloadProgress.value.length || state.cancellingResourceIds.value.length || deps.isStateUncertain()) return
    deps.bumpStatusVersion()
    state.resourceActionKey.value = `remove-${resourceId}`
    try {
      const result = await client.remove([resourceId])
      deps.bumpStatusVersion()
      state.resourceStatus.value = normalizeResourceStatus(result.status)
      const skipped = [resourceId].filter((id) => !result.removed.includes(id) && !result.failed.some((item) => item.resourceId === id))
      state.resourceMessage.value = t('settings.resource.removalResult', {
        removed: result.removed.join(' / ') || '—',
        skipped: skipped.join(' / ') || '—',
        failed: result.failed.map((item) => item.resourceId + ': ' + item.reason).join('; ') || '—',
      })
      state.resourceMessageType.value = result.success ? 'success' : 'warning'
      if (result.success) {
        deps.notify.success(t('settingsPanel.message.removeModelOk', {
          label,
          size: deps.formatBytes(result.reclaimedBytes),
        }))
      } else {
        deps.notify.warning(result.failed.map((item) => item.reason).join('; ') || result.message)
      }
    } catch (error) {
      deps.notify.error(deps.describeFailure(error, t('settings.resource.taskFailed')))
    } finally {
      state.resourceActionKey.value = ''
    }
  }

  const resourceIdsForSettingsPatch = (patch: SettingsPatch): ManagedModelResourceId[] => {
    const ids: ManagedModelResourceId[] = []
    const asr = patch.asr as { provider?: unknown } | undefined
    const tts = patch.tts as Record<string, unknown> | undefined
    const svc = patch.svc as { provider?: unknown } | undefined
    const memory = patch.memory as { embedding_model?: unknown } | undefined
    if (asr?.provider === 'sherpa-onnx-online') ids.push('sherpa_online', 'sherpa')
    if (asr?.provider === 'sherpa-onnx') ids.push('sherpa')
    if (tts && (tts.provider ?? deps.getTtsProvider()) === 'genie-tts') ids.push('tts')
    if (svc?.provider === 'soulx-service') ids.push('soulx')
    if (typeof memory?.embedding_model === 'string') ids.push('embedding')
    return [...new Set(ids)]
  }

  const prepareResourcesForSettingsPatch = async (patch: SettingsPatch) => {
    const ids = resourceIdsForSettingsPatch(patch).filter((id) => !state.resourceDownloadOptions.value.find((item) => item.id === id)?.ready)
    if (ids.length === 0) return
    await runResourceCommand('first-use-download', () => client.prepare(ids), ids)
  }

  const downloadSelectedResources = async () => {
    const requiredMissing = state.resourceDownloadOptions.value
      .filter((item) => item.requiredOnFirstRun && !item.ready)
      .map((item) => item.id)
    const ids = [...new Set([...state.selectedResourceIds.value, ...requiredMissing])]
    if (ids.length === 0) return
    await runResourceCommand('selected-download', () => client.prepare(ids), ids)
    state.selectedResourceIds.value = state.selectedResourceIds.value.filter((id) => {
      const item = state.resourceDownloadOptions.value.find((option) => option.id === id)
      return item ? !item.ready : false
    })
  }

  return {
    runResourceCommand,
    cancelActiveResourceDownloads,
    prepareResource,
    importSoulxReference,
    removeModelResource,
    resourceIdsForSettingsPatch,
    prepareResourcesForSettingsPatch,
    downloadSelectedResources,
  }
}
