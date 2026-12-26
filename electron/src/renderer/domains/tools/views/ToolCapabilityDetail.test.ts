import { createSSRApp } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { CapabilityDescriptor } from '../../../../shared/capability'
import { createCapabilityPresentation } from '../capabilityPresentation'

vi.mock('element-plus/es/components/empty/style/css', () => ({}))
vi.mock('element-plus/es/components/tag/style/css', () => ({}))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
import ToolCapabilityDetail from './ToolCapabilityDetail.vue'

const presentation = createCapabilityPresentation({
  translate: (key) => key,
  descriptionOverrides: () => ({ byId: { 'test.tool': 'Localized description' }, byName: {}, byDescription: {} }),
  riskOptions: () => [{ value: 'high', label: 'High risk' }],
})
const {
  kindTagType, kindLabel, displayCapabilityDescription, riskLabel, riskHint,
  ownerLabel, formatTimeout, capabilityTags, schemaSummary, schemaPreview,
} = presentation
const formatters = {
  kindTagType, kindLabel, displayCapabilityDescription, riskLabel, riskHint,
  ownerLabel, formatTimeout, capabilityTags, schemaSummary, schemaPreview,
}
const capability: CapabilityDescriptor = {
  id: 'test.tool', name: 'Test capability', description: 'Raw description',
  type: 'tool', kind: 'plugin-tool', source: 'plugin', riskLevel: 'high', requiresApproval: true,
  owner: 'mcp:example', timeoutMs: 1500, scopes: ['files:read'],
  tags: ['search'], contributionCategories: ['research'],
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
}

function renderDetail(item: CapabilityDescriptor | null, overrides: Partial<typeof formatters> = {}) {
  return renderToString(createSSRApp(ToolCapabilityDetail, { capability: item, ...formatters, ...overrides }))
}

describe('ToolCapabilityDetail', () => {
  it('preserves the detail structure and existing capability formatting', async () => {
    const html = await renderDetail(capability)

    expect(html).toMatch(/^<aside class="detail-pane"/)
    expect(html).toMatch(/<h3[^>]*>Test capability<\/h3>/)
    expect(html).toContain('Localized description')
    expect(html).not.toContain('Raw description')
    expect(html).toContain('el-tag--success')
    expect(html).toContain('risk-high')
    expect(html).toContain('High risk')
    expect(html).toContain('tools.riskHint.confirm')
    expect(html).toContain('MCP example')
    expect(html).toContain('2s')
    expect(html).toContain('<details class="capability-identity-details"')
    expect(html).toMatch(/<code[^>]*>test.tool<\/code>/)
    expect(html).toContain('files:read')
    expect(html).toContain('search')
    expect(html).toContain('research')
    expect(html).toMatch(/<strong[^>]*>query<\/strong>/)
    expect(html).toContain(schemaPreview(capability.inputSchema).replaceAll('"', '&quot;'))
    expect(html).not.toContain('tools.emptySelection')
    expect(html).not.toContain('<button')
  })

  it('uses the supplied presentation functions', async () => {
    const description = vi.fn(() => 'Parent description')
    const timeout = vi.fn(() => 'Parent timeout')
    const html = await renderDetail(capability, { displayCapabilityDescription: description, formatTimeout: timeout })

    expect(html).toContain('Parent description')
    expect(html).toContain('Parent timeout')
    expect(description).toHaveBeenCalledWith(capability)
    expect(timeout).toHaveBeenCalledWith(1500)
  })

  it('preserves defaults for missing optional metadata', async () => {
    const html = await renderDetail({
      id: 'bare', name: 'Bare capability', description: '', type: 'tool',
      kind: 'builtin-tool', source: 'builtin', riskLevel: 'safe', requiresApproval: false,
    })

    for (const key of [
      'tools.kindFallback.builtin', 'tools.riskHint.default', 'tools.state.notDeclared',
      'tools.timeout.default', 'tools.noScopes', 'tools.noTags', 'tools.schema.noFields',
    ]) expect(html).toContain(key)
    expect(html).toContain('risk-safe')
    expect(html).toMatch(/<pre[^>]*>\{\}<\/pre>/)
  })

  it('renders the empty selection without invoking capability formatters', async () => {
    const description = vi.fn()
    const html = await renderDetail(null, { displayCapabilityDescription: description })

    expect(html).toMatch(/^<aside class="detail-pane"/)
    expect(html).toContain('tools.emptySelection')
    expect(html).not.toContain('detail-heading')
    expect(description).not.toHaveBeenCalled()
  })
})
