import { createSSRApp } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { describe, expect, it, vi } from 'vitest'

vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/empty/style/css', () => ({}))
vi.mock('element-plus/es/components/checkbox/style/css', () => ({}))
vi.mock('element-plus/es/components/icon/style/css', () => ({}))
vi.mock('element-plus/es/components/input/style/css', () => ({}))
vi.mock('element-plus/es/components/option/style/css', () => ({}))
vi.mock('element-plus/es/components/select/style/css', () => ({}))
vi.mock('element-plus/es/components/tag/style/css', () => ({}))
import ToolSkillsPanel from './ToolSkillsPanel.vue'
import type { ImportedSkillCatalogItem } from '../importedSkillFormat'

const catalog: ImportedSkillCatalogItem[] = [
  {
    id: 'built-in', name: 'Built-in skill', description: 'Curated description', category: 'development',
    source: 'project', status: 'built-in', fit: 'high', installed: true, enabled_codex: true,
  },
  {
    id: 'imported', name: 'Imported skill', description: 'User description', category: 'companion',
    source: 'imported', status: 'built-in', fit: 'medium', installed: true, enabled_codex: true, imported: true,
  },
]

describe('ToolSkillsPanel boundary', () => {
  it('renders the supplied catalog projection and imported selection state', async () => {
    const html = await renderToString(createSSRApp(ToolSkillsPanel, {
      allSkillItems: catalog,
      filteredSkillItems: catalog,
      importedSkillCount: 1,
      selectedSkillIds: new Set(['imported']),
      searchText: 'skill',
      categoryFilter: 'all',
      hasActiveSkillFilter: true,
      canDeleteFilteredSkills: true,
      loadingImportedSkills: false,
      savingImportedSkills: false,
      importedSkillBackendReady: true,
      importedSkillStorageError: '',
    }))

    expect(html).toContain('Built-in skill')
    expect(html).toContain('Imported skill')
    expect(html).toMatch(/class="selected skill-card"/)
  })
})
