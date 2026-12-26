import { describe, expect, it } from 'vitest'
import type { SkillCatalogItem } from '../../../shared/capability'
import type { ImportedSkillCatalogItem } from './importedSkillFormat'
import {
  canDeleteFilteredImportedSkills,
  filterSkillCatalogItems,
  getImportedSkillSelectionProjection,
  getSkillCategoryOptions,
  mergeSkillCatalogItems,
  skillCategoryLabel,
  skillStorageLabel,
  skillStorageTagType,
} from './skillCatalogProjection'

const translate = (key: string) => ({
  'tools.skillCategory.companion': '陪伴',
  'tools.skillCategory.development': '开发',
  'tools.skills.storageSaving': '保存中',
  'tools.skills.storageLoading': '加载中',
  'tools.skills.storageBackend': '后端',
  'tools.skills.storageLocal': '本地',
}[key] || key)

const curated = [
  { id: 'built-in', name: 'Built-in', description: 'base', category: 'companion', source: 'project', status: 'built-in', fit: 'high', installed: true, enabled_codex: true },
  { id: 'shared', name: 'Curated', description: 'base', category: 'development', source: 'project', status: 'built-in', fit: 'high', installed: true, enabled_codex: true },
] as SkillCatalogItem[]

const imported = [
  { id: 'shared', name: 'Imported', description: 'custom file', category: 'development', source: 'imported', status: 'built-in', fit: 'medium', installed: true, enabled_codex: true, imported: true, tags: ['custom'] },
  { id: 'custom', name: 'Custom', description: 'voice helper', category: 'companion', source: 'imported', status: 'built-in', fit: 'medium', installed: true, enabled_codex: true, imported: true, tags: ['voice'] },
] as ImportedSkillCatalogItem[]

describe('skill catalog projection', () => {
  it('merges curated and imported items with imported overrides', () => {
    const result = mergeSkillCatalogItems(curated, imported)
    expect(result.map(item => [item.id, item.imported])).toEqual([
      ['built-in', false],
      ['shared', true],
      ['custom', true],
    ])
    expect(result.find(item => item.id === 'shared')?.name).toBe('Imported')
  })

  it('filters catalog items by category, query and tags', () => {
    const result = filterSkillCatalogItems(imported, { category: 'companion', query: 'VOICE' })
    expect(result.map(item => item.id)).toEqual(['custom'])
    expect(getSkillCategoryOptions([...curated, ...imported], translate)).toEqual(['development', 'companion'])
    expect(skillCategoryLabel('companion', translate)).toBe('陪伴')
  })

  it('projects imported selection state without mutating the source set', () => {
    const result = getImportedSkillSelectionProjection(imported, new Set(['custom']))
    expect(result.importedIds).toEqual(['shared', 'custom'])
    expect(result.selectedCount).toBe(1)
    expect(result.selectedImportedCount).toBe(1)
    expect(result.allImportedSelected).toBe(false)
    expect(result.importedIndeterminate).toBe(true)
    expect(canDeleteFilteredImportedSkills(true, imported)).toBe(true)
    expect(canDeleteFilteredImportedSkills(false, imported)).toBe(false)
  })

  it('projects storage status labels and tag types', () => {
    expect(skillStorageLabel({ saving: true, loading: false, backendReady: false }, translate)).toBe('保存中')
    expect(skillStorageTagType({ saving: false, loading: false, backendReady: true })).toBe('success')
    expect(skillStorageTagType({ saving: false, loading: false, backendReady: false, storageError: 'offline' })).toBe('warning')
  })
})
