import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { compileTemplate, parse } from '@vue/compiler-sfc'
import * as Vue from 'vue'
import { createRenderer, nextTick, reactive, ssrContextKey, toRefs, type ComputedRef } from 'vue'
import ChatMessageList from './ChatMessageList.vue'
import { renderMarkdown } from '@/utils/markdown'

vi.mock('@/utils/markdown', () => ({ renderMarkdown: vi.fn((text: string) => `<p>${text}</p>`) }))
vi.mock('element-plus', () => ({ ElIcon: {}, ElTooltip: {}, ElButton: {}, ElInput: {} }))
vi.mock('element-plus/es/components/icon/style/css', () => ({}))
vi.mock('element-plus/es/components/tooltip/style/css', () => ({}))
vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/input/style/css', () => ({}))

interface HostNode {
  parent: HostNode | null
  children: HostNode[]
}
const createNode = (): HostNode => ({ parent: null, children: [] })
const removeNode = (node: HostNode) => {
  const siblings = node.parent?.children
  if (siblings) siblings.splice(siblings.indexOf(node), 1)
  node.parent = null
}
const renderer = createRenderer<HostNode, HostNode>({
  createElement: createNode, createText: createNode, createComment: createNode,
  setText() {}, setElementText() {}, patchProp() {},
  insert(node, parent, anchor = null) {
    removeNode(node)
    const index = anchor ? parent.children.indexOf(anchor) : parent.children.length
    parent.children.splice(index, 0, node)
    node.parent = parent
  },
  remove: removeNode,
  parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
})

describe('historical answer rendering', () => {
  afterEach(() => vi.clearAllMocks())

  it('reuses historical HTML across stream deltas and refreshes edits and session changes', async () => {
    const props = reactive({
      messages: Array.from({ length: 100 }, (_, id) => ({ id, role: 'assistant', content: `answer ${id}` })),
      currentText: '',
      contextStartIndex: -1,
      isGenerating: true,
      pendingAssistantLabel: '',
      editingMessage: { index: -1, content: '', saving: false },
      searchMatches: [],
      activeSearchMessageIndex: null,
      messageTranslatingIndex: null,
      contextMenu: { visible: false, x: 0, y: 0, index: -1 },
      canRegenerateFromIndex: () => true,
    })
    const filename = new URL('./ChatMessageList.vue', import.meta.url)
    const { descriptor } = parse(readFileSync(filename, 'utf8'))
    const compiled = compileTemplate({
      source: descriptor.template!.content,
      filename: filename.pathname,
      id: 'chat-message-list-test',
      compilerOptions: { mode: 'function' },
    })
    expect(compiled.errors).toEqual([])
    const templateRender = new Function('Vue', compiled.code)(Vue)
    let state!: { presentedMessages: ComputedRef<{ answerHtml: string }[]> }
    const app = renderer.createApp({ setup(_, context) {
      state = Reflect.apply(Reflect.get(ChatMessageList, 'setup'), null, [props, context])
      return { ...state, ...toRefs(props) }
    }, render: templateRender })
    app.provide(ssrContextKey, { modules: new Set() })
    app.config.warnHandler = () => {}
    app.mount(createNode())
    try {
      const historyCalls = () => vi.mocked(renderMarkdown).mock.calls.filter(([text]) => text.startsWith('answer ')).length
      expect(historyCalls()).toBe(100)
      for (let delta = 1; delta <= 20; delta += 1) {
        props.currentText = `stream ${delta}`
        await nextTick()
      }
      expect(historyCalls()).toBe(100)
      expect(vi.mocked(renderMarkdown).mock.calls.filter(([text]) => text.startsWith('stream '))).toHaveLength(20)
      props.messages[0]!.content = 'edited answer'
      await nextTick()
      expect(state.presentedMessages.value[0]?.answerHtml).toBe('<p>edited answer</p>')
      props.messages = [{ id: 0, role: 'assistant', content: 'other session' }]
      await nextTick()
      expect(state.presentedMessages.value).toHaveLength(1)
      expect(state.presentedMessages.value[0]?.answerHtml).toBe('<p>other session</p>')
    } finally {
      app.unmount()
    }
  })
})
