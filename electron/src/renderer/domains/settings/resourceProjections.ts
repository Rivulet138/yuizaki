import type {
  ManagedModelResourceId,
  ModelResourceStatusPayload,
  ResumableResourceDownload,
  ResourceDownloadProgress,
} from '@/../shared/resource-manager'

export type ResourceDownloadOption = {
  id: ManagedModelResourceId
  label: string
  ready: boolean
  version: string
  requiredOnFirstRun: boolean
  license: string
  downloadBytes: number
  resumable: ResumableResourceDownload | null
}

type Translate = (key: string) => string

export const getCancellableResourceIds = (
  activeResourceIds: ManagedModelResourceId[],
  activeDownloads: ResourceDownloadProgress[],
): ManagedModelResourceId[] => [...new Set([
  ...activeResourceIds,
  ...activeDownloads.map(progress => progress.resourceId),
])]

export const buildResourceDownloadOptions = (
  status: ModelResourceStatusPayload | null | undefined,
  translate: Translate,
): ResourceDownloadOption[] => {
  if (!status) return []
  const options: Array<Omit<ResourceDownloadOption, 'resumable'>> = [
    { ...status.sherpaOnline.metadata, id: 'sherpa_online', label: translate('settingsPanel.resourceSherpaOnline'), ready: status.sherpaOnline.ready },
    { ...status.sherpa.metadata, id: 'sherpa', label: translate('settingsPanel.resourceSherpa'), ready: status.sherpa.ready },
    { ...status.tts.metadata, id: 'tts', label: 'Genie TTS', ready: status.tts.ready },
    { ...status.embedding.metadata, id: 'embedding', label: translate('settingsPanel.resourceEmbedding'), ready: status.embedding.ready },
    { ...status.soulx.metadata, id: 'soulx', label: translate('settingsPanel.resourceSoulx'), ready: status.soulx.ready },
  ]
  return options.map(item => ({
    ...item,
    resumable: status.resumableDownloads.find(download => download.resourceId === item.id) ?? null,
  }))
}

export const getRequiredResourceIds = (
  status: ModelResourceStatusPayload | null | undefined,
  selectedResourceIds: ManagedModelResourceId[],
): ManagedModelResourceId[] => {
  if (!status || selectedResourceIds.length > 0) return selectedResourceIds
  return [
    { id: 'sherpa_online' as const, status: status.sherpaOnline },
    { id: 'sherpa' as const, status: status.sherpa },
    { id: 'tts' as const, status: status.tts },
    { id: 'embedding' as const, status: status.embedding },
  ]
    .filter(item => item.status.metadata.requiredOnFirstRun && !item.status.ready)
    .map(item => item.id)
}
