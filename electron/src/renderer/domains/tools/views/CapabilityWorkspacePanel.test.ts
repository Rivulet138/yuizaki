import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { compileTemplate, parse } from '@vue/compiler-sfc'
import * as Vue from 'vue'
import { createRenderer, defineComponent, h, nextTick, reactive, ssrContextKey, toRefs } from 'vue'
import { ElAlert, ElButton, ElEmpty, ElIcon, ElInput, ElOption, ElSelect, ElTag } from 'element-plus'
import ToolCapabilityDetail from './ToolCapabilityDetail.vue'
import type { CapabilityDescriptor, CapabilityKind, CapabilityRiskLevel } from '../../../../shared/capability'
import { createCapabilityPresentation } from '../capabilityPresentation'
import CapabilityWorkspacePanel from './CapabilityWorkspacePanel.vue'

vi.mock('element-plus', async () => {
  const vue = await import('vue')
  const control = (tag: string, model = false) => vue.defineComponent({
    inheritAttrs: false,
    props: ['modelValue', 'description', 'clearable', 'placeholder', 'type', 'loading', 'showIcon', 'closable', 'size', 'plain', 'effect', 'disabled'],
    setup(props, { attrs, slots, emit }) {
      return () => vue.h(tag, {
        ...attrs,
        ...(model && tag === 'input' ? { value: props.modelValue, onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value) } : {}),
        ...(tag === 'select' ? { value: props.modelValue, onChange: (event: Event) => {
          const value = (event.target as HTMLSelectElement).value
          emit('update:modelValue', value)
          emit('change', value)
        } } : {}),
        ...(props.description ? { 'data-description': props.description } : {}),
      }, slots.default?.())
    },
  })
  return {
    ElAlert: control('div'), ElButton: control('button'), ElEmpty: control('div'), ElIcon: control('span'),
    ElInput: control('input', true), ElOption: control('option'), ElSelect: control('select', true), ElTag: control('span'),
  }
})
vi.mock('element-plus/es/components/alert/style/css', () => ({}))
vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/empty/style/css', () => ({}))
vi.mock('element-plus/es/components/icon/style/css', () => ({}))
vi.mock('element-plus/es/components/input/style/css', () => ({}))
vi.mock('element-plus/es/components/option/style/css', () => ({}))
vi.mock('element-plus/es/components/select/style/css', () => ({}))
vi.mock('element-plus/es/components/tag/style/css', () => ({}))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('./ToolCapabilityDetail.vue', async () => {
  const vue = await import('vue')
  return { default: vue.defineComponent({
    props: ['capability'],
    setup(props) { return () => vue.h('aside', props.capability?.id || 'tools.emptySelection') },
  }) }
})

interface HostNode { tag: string; parent: HostNode | null; children: HostNode[]; props: Record<string, unknown>; text: string }
const node = (tag: string, text = ''): HostNode => ({ tag, parent: null, children: [], props: {}, text })
const remove = (child: HostNode) => {
  if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
  child.parent = null
}
const renderer = createRenderer<HostNode, HostNode>({
  createElement: tag => node(tag), createText: text => node('#text', text), createComment: text => node('#comment', text),
  setText: (target, text) => { target.text = text },
  setElementText: (target, text) => { target.children = []; target.text = text },
  patchProp: (target, key, _previous, value) => { target.props[key] = value },
  insert(child, parent, anchor = null) {
    remove(child)
    const index = anchor ? parent.children.indexOf(anchor) : parent.children.length
    parent.children.splice(index < 0 ? parent.children.length : index, 0, child)
    child.parent = parent
  },
  remove, parentNode: child => child.parent,
  nextSibling: child => child.parent?.children[child.parent.children.indexOf(child) + 1] ?? null,
})

const capability: CapabilityDescriptor = {
  id: 'test.capability', name: 'Test capability', description: 'Capability description', type: 'tool',
  kind: 'plugin-tool', source: 'plugin', riskLevel: 'high', requiresApproval: true,
  inputSchema: { type: 'object' },
}
const presentation = createCapabilityPresentation({
  translate: key => key,
  descriptionOverrides: () => ({ byId: {}, byName: {}, byDescription: {} }),
  riskOptions: () => [{ value: 'high', label: 'High risk' }],
})
function findAll(root: HostNode, predicate: (item: HostNode) => boolean): HostNode[] {
  return [...(predicate(root) ? [root] : []), ...root.children.flatMap(child => findAll(child, predicate))]
}
function textOf(root: HostNode): string { return root.text + root.children.map(textOf).join('') }

describe('CapabilityWorkspacePanel', () => {
  afterEach(() => vi.clearAllMocks())

  it('renders capability rows and forwards filter and action events', async () => {
    const props = reactive({
      searchText: '', filterKind: 'mcp-tool' as CapabilityKind | '', filterRisk: '' as CapabilityRiskLevel | '',
      filterApproval: 'all' as 'all' | 'required' | 'free', activeFilterLabel: 'MCP tools',
      sourceCards: [{ kind: '' as const, title: 'All', count: 1 }, { kind: 'mcp-tool' as const, title: 'MCP', count: 1 }],
      riskOptions: [{ value: 'high' as const, label: 'High risk' }], loadingSnapshots: false, loadingCapabilities: false,
      capabilityLoadError: 'Network unavailable', filteredCapabilities: [capability], selectedCapability: capability, presentation,
    })
    const events = { search: vi.fn(), kind: vi.fn(), risk: vi.fn(), approval: vi.fn(), source: vi.fn(), select: vi.fn(), refresh: vi.fn(), retry: vi.fn(), manage: vi.fn() }
    const filename = new URL('./CapabilityWorkspacePanel.vue', import.meta.url)
    const { descriptor } = parse(readFileSync(filename, 'utf8'))
    const compiled = compileTemplate({
      source: descriptor.template!.content,
      filename: filename.pathname,
      id: 'capability-workspace-test',
      compilerOptions: { mode: 'function' },
    })
    expect(compiled.errors).toEqual([])
    const templateRender = new Function('Vue', compiled.code)(Vue) as () => unknown
    const mountedPanel = {
      ...CapabilityWorkspacePanel,
      setup(panelProps: object, context: object) {
        const bindings = Reflect.apply(Reflect.get(CapabilityWorkspacePanel, 'setup'), null, [panelProps, context]) as Record<string, unknown>
        return { ...bindings, ...toRefs(panelProps) }
      },
      render: templateRender,
    }
    const app = renderer.createApp(defineComponent({
      setup: () => () => h(mountedPanel, {
        ...props,
        'onUpdate:searchText': events.search,
        'onUpdate:filterKind': events.kind,
        'onUpdate:filterRisk': events.risk,
        'onUpdate:filterApproval': events.approval,
        onSourceChange: events.source, onSelect: events.select, onRefresh: events.refresh,
        onRetry: events.retry, onManageMcp: events.manage,
      }),
    }))
    const iconStub = defineComponent({ setup: () => () => h('i') })
    for (const [name, component] of Object.entries({
      ElAlert, ElButton, ElEmpty, ElIcon, ElInput, ElOption, ElSelect, ElTag, ToolCapabilityDetail,
      Refresh: iconStub, Search: iconStub,
    })) app.component(name, component)
    app.provide(ssrContextKey, { modules: new Set() })
    const root = node('root')
    app.mount(root)
    try {
      expect(textOf(root)).toContain('Capability description')
      expect(textOf(root)).toContain('test.capability')
      expect(textOf(root)).toContain('Network unavailable')
      expect(findAll(root, item => item.tag === 'button')).toHaveLength(4)

      findAll(root, item => item.tag === 'input')[0]?.props.onInput?.({ target: { value: 'capability' } })
      const selects = findAll(root, item => item.tag === 'select')
      selects[0]?.props.onChange?.({ target: { value: 'mcp-tool' } })
      selects[1]?.props.onChange?.({ target: { value: 'high' } })
      selects[2]?.props.onChange?.({ target: { value: 'required' } })
      await nextTick()
      expect(events.search).toHaveBeenCalledWith('capability')
      expect(events.kind).toHaveBeenCalledWith('mcp-tool')
      expect(events.risk).toHaveBeenCalledWith('high')
      expect(events.approval).toHaveBeenCalledWith('required')
      expect(events.source).toHaveBeenCalledOnce()

      const buttons = findAll(root, item => item.tag === 'button')
      const click = (item: HostNode | undefined) => (item?.props.onClick as ((event: object) => void) | undefined)?.({ stopPropagation() {} })
      click(buttons.find(item => textOf(item).includes('tools.manageMcp')))
      click(buttons.find(item => textOf(item).includes('tools.refreshCapabilities')))
      click(buttons.find(item => textOf(item).includes('tools.retry')))
      click(buttons.find(item => textOf(item).includes('Test capability')))
      expect(events.manage).toHaveBeenCalledOnce()
      expect(events.refresh).toHaveBeenCalledOnce()
      expect(events.retry).toHaveBeenCalledOnce()
      expect(events.select).toHaveBeenCalledWith('test.capability')
    } finally {
      app.unmount()
    }
  })
})



