import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { localeTables } from './fullCatalog'

const components = [
  'domains/prompt/views/PromptPanel.vue',
  'domains/prompt/components/SessionPersonaOverrides.vue',
  'shared/components/prompt/WorkspacePromptEditor.vue',
  'domains/tools/views/ToolPanel.vue',
]
const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

describe('prompt and tool panel UI translations', () => {
  it.each(components)('keeps %s UI in the locale tables', path => {
    const text = source(path)
    expect(text).not.toMatch(/\bcopy\s*\(/)
    expect(text).not.toMatch(/[\u3400-\u4dbf\u4e00-\u9fff]/)
    for (const match of text.matchAll(/\bt\(['"]([^'"]+)['"]/g)) {
      for (const locale of ['zh-CN', 'en-US', 'ja-JP'] as const) {
        expect(localeTables[locale][match[1]], `${locale} ${match[1]}`).toBeTruthy()
      }
    }
  })

  it('preserves workspace defaults and user-authored prompt values', () => {
    const editor = source('shared/components/prompt/WorkspacePromptEditor.vue')
    expect(editor).toContain('source.workPrompt : defaultWorkPrompt()')
    expect(editor).toContain('source.dailyPrompt : defaultDailyPrompt()')
    expect(editor).toContain('clonePromptEngineering(promptEngineeringModel)')
    expect(editor).toContain('cloneRoleCard')
    const session = source('domains/prompt/components/SessionPersonaOverrides.vue')
    expect(session).toContain('const payload = value === null ? null : clone(value)')
    expect(session).toContain('{ persona_overrides: payload }')
    expect(session).toContain("workspaceStore.activeWorkspace.context.roleCard[field] || ''")
  })
})
