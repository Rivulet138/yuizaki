import { describe, expect, it } from 'vitest'
import { normalizeImportedSkill, parseImportedSkillJson, parseImportedSkillMarkdown } from './importedSkillFormat'

const fallbackDescription = 'Imported skill'

describe('imported skill format', () => {
  it('normalizes JSON payloads and infers a category', () => {
    const [skill] = parseImportedSkillJson(JSON.stringify({
      name: 'Voice companion',
      description: 'Speech and memory support',
      tags: ['voice', 'memory'],
    }), 'voice.json', fallbackDescription, 'Invalid JSON')

    expect(skill).toMatchObject({
      id: 'imported.skill.voice-companion',
      name: 'Voice companion',
      category: 'companion',
      source: 'imported',
      executionReady: false,
      runtimeBinding: 'catalog_only',
      imported: true,
    })
  })

  it('parses markdown frontmatter and preserves explicitly supported values', () => {
    const skill = parseImportedSkillMarkdown(
      '---\nname: Research helper\ncategory: research\nfit: high\ntags: search, docs\n---\n# Research helper\nFind reliable sources.',
      'research.md',
      fallbackDescription,
    )

    expect(skill).toMatchObject({ name: 'Research helper', category: 'research', fit: 'high', tags: ['search', 'docs'] })
  })

  it('drops non-records and falls back to safe defaults', () => {
    expect(normalizeImportedSkill(null, 'fallback', fallbackDescription)).toBeNull()
    expect(normalizeImportedSkill({ name: 'unsafe/name', fit: 'unknown' }, 'fallback', fallbackDescription))
      .toMatchObject({ id: 'imported.skill.unsafe-name', fit: 'medium', description: fallbackDescription })
    expect(() => parseImportedSkillJson('{', 'broken.json', fallbackDescription, 'Invalid JSON'))
      .toThrow('Invalid JSON')
  })
})
