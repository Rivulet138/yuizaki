import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { compileTemplate, parse } from '@vue/compiler-sfc'
import { describe, expect, it } from 'vitest'
import { pluginPanelMessages } from '@/i18n/pluginPanelMessages'

const filename = fileURLToPath(new URL('./PluginDetailCard.vue', import.meta.url))
const source = readFileSync(filename, 'utf8')
const { descriptor } = parse(source, { filename })
const template = compileTemplate({ source: descriptor.template!.content, filename, id: 'plugin-detail-card-errors' }).code

describe('PluginDetailCard runtime errors', () => {
  it('shows a localized summary and preserves the raw plugin error in technical details', () => {
    expect(template).toContain('pluginPanel.latestRunFailed')
    expect(template).toContain('pluginPanel.technicalDetails')
    expect(template).toContain('selectedPluginState.lastError')
    expect(template).toContain("!== '—'")
  })

  it.each(['zh-CN', 'en-US', 'ja-JP'] as const)('provides plugin error messages in %s', locale => {
    expect(pluginPanelMessages[locale]['pluginPanel.latestRunFailed']).toBeTruthy()
    expect(pluginPanelMessages[locale]['pluginPanel.technicalDetails']).toBeTruthy()
  })
})
