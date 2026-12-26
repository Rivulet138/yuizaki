export type ResourcePresentationTranslate = (key: string) => string

export const formatStorageBytes = (value: number): string => {
  const bytes = Math.max(0, Number(value) || 0)
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`
}

export const formatResourceDownloadBytes = (value: number, perModelLabel: string): string => (
  value > 0 ? formatStorageBytes(value) : perModelLabel
)

export const storageCategoryLabel = (
  id: string,
  translate: ResourcePresentationTranslate,
): string => translate(`settings.storage.category.${id}`)
