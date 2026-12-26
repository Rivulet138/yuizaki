import { normalizeImportedSkill, type ImportedSkillCatalogItem } from './importedSkillFormat'

export const normalizeImportedSkillList = (
  items: unknown[],
  fallbackDescription: string,
): ImportedSkillCatalogItem[] => items
  .map((item, index) => normalizeImportedSkill(item, `stored-${index + 1}`, fallbackDescription))
  .filter((item): item is ImportedSkillCatalogItem => Boolean(item))
  .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))

export const mergeImportedSkillItems = (
  baseItems: ImportedSkillCatalogItem[],
  nextItems: ImportedSkillCatalogItem[],
): ImportedSkillCatalogItem[] => {
  const merged = new Map(baseItems.map(skill => [skill.id, skill]))
  for (const skill of nextItems) merged.set(skill.id, { ...skill, imported: true })
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

export const toPersistableImportedSkills = (skills: ImportedSkillCatalogItem[]) => skills.map(({ imported: _imported, ...skill }) => ({
  ...skill,
  source: 'imported',
  status: 'built-in',
  installed: true,
  enabled_codex: true,
  executionReady: false,
  runtimeBinding: 'catalog_only',
}))

export const readImportedSkillsFromStorage = (
  storage: Storage | undefined,
  storageKey: string,
  fallbackDescription: string,
): ImportedSkillCatalogItem[] => {
  if (!storage) return []
  try {
    const raw = storage.getItem(storageKey)
    const payload = raw ? JSON.parse(raw) : []
    return normalizeImportedSkillList(Array.isArray(payload) ? payload : [], fallbackDescription)
  } catch {
    return []
  }
}

export const writeImportedSkillsToStorage = (
  storage: Storage | undefined,
  storageKey: string,
  skills: ImportedSkillCatalogItem[],
): void => {
  if (!storage) return
  storage.setItem(storageKey, JSON.stringify(toPersistableImportedSkills(skills)))
}

export const readStorageFlag = (storage: Storage | undefined, storageKey: string): boolean => {
  if (!storage) return false
  try {
    return storage.getItem(storageKey) === '1'
  } catch {
    return false
  }
}

export const writeStorageFlag = (storage: Storage | undefined, storageKey: string, enabled: boolean): void => {
  if (!storage) return
  if (enabled) storage.setItem(storageKey, '1')
  else storage.removeItem(storageKey)
}
