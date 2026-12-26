import type { SkillCatalogItem } from '../../../shared/capability'
import type { ImportedSkillCatalogItem } from './importedSkillFormat'

export type SkillCategoryFilter = 'all' | string
export type SkillTagType = 'success' | 'warning' | 'danger' | 'info' | 'primary'

export type SkillCatalogFilterOptions = {
  query?: string
  category?: SkillCategoryFilter
}

export type ImportedSkillSelectionProjection = {
  importedItems: ImportedSkillCatalogItem[]
  importedIds: string[]
  selectedCount: number
  selectedImportedCount: number
  allImportedSelected: boolean
  importedIndeterminate: boolean
}

export type SkillStorageProjectionState = {
  saving: boolean
  loading: boolean
  backendReady: boolean
  storageError?: unknown
}

export const mergeSkillCatalogItems = (
  curatedItems: SkillCatalogItem[],
  importedItems: ImportedSkillCatalogItem[],
): ImportedSkillCatalogItem[] => {
  const merged = new Map<string, ImportedSkillCatalogItem>()
  for (const skill of curatedItems) merged.set(skill.id, { ...skill, imported: false })
  for (const skill of importedItems) merged.set(skill.id, { ...skill, imported: true })
  return [...merged.values()]
}

export const countBuiltInSkillItems = (items: ImportedSkillCatalogItem[]): number => (
  items.filter(item => !item.imported).length
)

export const skillCategoryLabel = (
  category: string,
  translate: (key: string) => string,
): string => {
  const labels: Record<string, string> = {
    companion: translate('tools.skillCategory.companion'),
    perception: translate('tools.skillCategory.perception'),
    development: translate('tools.skillCategory.development'),
    frontend: translate('tools.skillCategory.frontend'),
    research: translate('tools.skillCategory.research'),
    automation: translate('tools.skillCategory.automation'),
    document: translate('tools.skillCategory.document'),
    mcp: translate('tools.skillCategory.mcp'),
    governance: translate('tools.skillCategory.governance'),
    media: translate('tools.skillCategory.media'),
    authoring: translate('tools.skillCategory.authoring'),
    general: translate('tools.skillCategory.general'),
  }
  return labels[category] || category
}

export const getSkillCategoryOptions = (
  items: ImportedSkillCatalogItem[],
  translate: (key: string) => string,
): string[] => (
  [...new Set(items.map(item => item.category).filter(Boolean))]
    .sort((left, right) => skillCategoryLabel(left, translate).localeCompare(skillCategoryLabel(right, translate), 'zh-CN'))
)

export const filterSkillCatalogItems = (
  items: ImportedSkillCatalogItem[],
  filters: SkillCatalogFilterOptions,
): ImportedSkillCatalogItem[] => {
  const query = filters.query?.trim().toLowerCase() || ''
  const category = filters.category || 'all'
  return items.filter((item) => {
    if (category !== 'all' && item.category !== category) return false
    if (!query) return true
    return [
      item.name,
      item.description,
      item.category,
      ...(item.tags || []),
    ].filter(Boolean).join(' ').toLowerCase().includes(query)
  })
}

export const filterImportedSkillItems = (items: ImportedSkillCatalogItem[]): ImportedSkillCatalogItem[] => (
  items.filter(item => item.imported)
)

export const getImportedSkillSelectionProjection = (
  filteredItems: ImportedSkillCatalogItem[],
  selectedIds: ReadonlySet<string>,
): ImportedSkillSelectionProjection => {
  const importedItems = filterImportedSkillItems(filteredItems)
  const importedIds = importedItems.map(skill => skill.id)
  const selectedImportedCount = importedIds.filter(id => selectedIds.has(id)).length
  return {
    importedItems,
    importedIds,
    selectedCount: selectedIds.size,
    selectedImportedCount,
    allImportedSelected: importedIds.length > 0 && selectedImportedCount === importedIds.length,
    importedIndeterminate: selectedImportedCount > 0 && selectedImportedCount < importedIds.length,
  }
}

export const canDeleteFilteredImportedSkills = (
  hasActiveFilter: boolean,
  filteredItems: ImportedSkillCatalogItem[],
): boolean => hasActiveFilter && filterImportedSkillItems(filteredItems).length > 0

export const skillStorageLabel = (
  state: SkillStorageProjectionState,
  translate: (key: string) => string,
): string => {
  if (state.saving) return translate('tools.skills.storageSaving')
  if (state.loading) return translate('tools.skills.storageLoading')
  if (state.backendReady) return translate('tools.skills.storageBackend')
  return translate('tools.skills.storageLocal')
}

export const skillStorageTagType = (state: SkillStorageProjectionState): SkillTagType => {
  if (state.saving || state.loading) return 'info'
  if (state.backendReady) return 'success'
  return state.storageError ? 'warning' : 'info'
}
