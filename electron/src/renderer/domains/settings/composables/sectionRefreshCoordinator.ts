export interface SectionRefreshCoordinatorOptions<Section extends string> {
  getSection: () => Section
  isReady: () => boolean
  isVisible: (section: Section) => boolean
  refreshSection: (section: Section) => Promise<unknown> | unknown
  onError?: (error: unknown) => void
}

export function createSectionRefreshCoordinator<Section extends string>(
  options: SectionRefreshCoordinatorOptions<Section>,
): () => Promise<void> {
  const requests = new Map<Section, Promise<void>>()

  return () => {
    const section = options.getSection()
    if (!options.isReady() || !options.isVisible(section)) return Promise.resolve()

    const existing = requests.get(section)
    if (existing) return existing

    const request = Promise.resolve()
      .then(() => options.refreshSection(section))
      .then(() => undefined)
      .catch((error: unknown) => options.onError?.(error))
      .finally(() => { requests.delete(section) })
    requests.set(section, request)
    return request
  }
}
