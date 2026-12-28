import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { compileTemplate, parse } from '@vue/compiler-sfc'
import { describe, expect, it } from 'vitest'
import { memoryAdvancedToolsMessages } from '@/i18n/memoryAdvancedToolsMessages'

const filename = fileURLToPath(new URL('./MemoryAdvancedTools.vue', import.meta.url))
const source = readFileSync(filename, 'utf8')
const { descriptor } = parse(source, { filename })
const template = compileTemplate({ source: descriptor.template!.content, filename, id: 'memory-advanced-tools-errors' }).code

describe('MemoryAdvancedTools rebuild errors', () => {
  it('shows localized recovery context and keeps both raw failures in technical details', () => {
    expect(template).toContain('memoryView.rebuildFailed')
    expect(template).toContain('memoryView.rebuildMonitorFailed')
    expect(template).toContain('memoryView.technicalDetails')
    expect(template).toContain('rebuildJob.last_error')
    expect(template).toContain('rebuildMonitorError')
    expect(template).not.toContain('interpolation')
  })

  it.each(['zh-CN', 'en-US', 'ja-JP'] as const)('provides rebuild error messages in %s', locale => {
    expect(memoryAdvancedToolsMessages[locale]['memoryView.rebuildFailed']).toBeTruthy()
    expect(memoryAdvancedToolsMessages[locale]['memoryView.rebuildMonitorFailed']).toBeTruthy()
    expect(memoryAdvancedToolsMessages[locale]['memoryView.technicalDetails']).toBeTruthy()
  })
})
