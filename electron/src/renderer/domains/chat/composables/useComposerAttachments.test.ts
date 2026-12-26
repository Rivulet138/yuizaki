import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useComposerAttachments } from './useComposerAttachments'

const mocks = vi.hoisted(() => ({ warning: vi.fn() }))
vi.mock('element-plus', () => ({ ElMessage: { warning: mocks.warning } }))
vi.mock('@/i18n', () => ({ useI18n: () => ({
  t: (key: string, params?: Record<string, string>) => {
    if (key === 'chatPanel.panel.attachmentHeader') return `${params?.name} (${params?.type}, ${params?.size})`
    if (key === 'chatPanel.panel.attachmentIntro') return `Attachments\n${params?.content}`
    if (key === 'chatPanel.panel.attachmentTruncated') return '[truncated]'
    return `${key}:${params?.name}`
  },
}) }))

class Reader {
  static pending: Reader[] = []
  static throwOnRead = false
  result = ''
  error = new Error('read failed')
  onload?: () => void
  onerror?: () => void
  onabort?: () => void
  readAsText() {
    if (Reader.throwOnRead) throw this.error
    Reader.pending.push(this)
  }
  abort = vi.fn(() => this.onabort?.())
  finish(text: string) { this.result = text; this.onload?.() }
  fail() { this.onerror?.() }
}
const file = (name = 'notes.txt', type = 'text/plain', size = 10) => ({ name, type, size }) as File
const latestReader = () => Reader.pending[Reader.pending.length - 1]!
const setup = () => {
  const context = { session: 'a', workspace: 'work', disposed: false }
  const inputText = ref('')
  const attachments = useComposerAttachments({
    inputText,
    sessionId: () => context.session,
    workspaceId: () => context.workspace,
    isDisposed: () => context.disposed,
  })
  return { ...attachments, context, inputText }
}

beforeEach(() => {
  Reader.pending = []
  Reader.throwOnRead = false
  mocks.warning.mockReset()
  vi.stubGlobal('FileReader', Reader)
})
afterEach(() => vi.unstubAllGlobals())

describe('composer attachments', () => {
  it('keeps the picker filter and opens its input only when present', () => {
    const state = setup()
    expect(state.attachmentAccept).toBe('text/*,.txt,.md,.markdown,.json,.jsonl,.csv,.tsv,.log,.yaml,.yml,.xml,.html,.css,.js,.ts,.tsx,.jsx,.vue,.py,.bat,.ps1,.sh')
    expect(() => state.triggerFilePicker()).not.toThrow()
    const click = vi.fn()
    state.fileInput.value = { click } as unknown as HTMLInputElement
    state.triggerFilePicker()
    expect(click).toHaveBeenCalledOnce()
  })

  it('accepts text MIME types and case-insensitive extensions, preserving file order and metadata', async () => {
    const state = setup()
    const pending = state.addFiles([file('custom.data'), file('SOURCE.TS', '', 1024 * 1024)])
    expect(state.attachmentReads.value).toBe(1)
    latestReader().finish('first')
    await Promise.resolve()
    expect(Reader.pending).toHaveLength(2)
    latestReader().finish('second')
    await pending
    expect(state.attachmentReads.value).toBe(0)
    expect(state.attachments.value).toEqual([
      expect.objectContaining({ id: expect.stringMatching(/^att_/), name: 'custom.data', type: 'text/plain', size: 10, kind: 'text', content: 'first' }),
      expect.objectContaining({ name: 'SOURCE.TS', type: 'text/plain', size: 1024 * 1024, kind: 'text', content: 'second' }),
    ])
    expect(mocks.warning).not.toHaveBeenCalled()
  })

  it('skips images, unsupported files and oversized text before creating a reader', async () => {
    const state = setup()
    await state.addFiles([file('photo.txt', 'image/png'), file('archive.bin', 'application/octet-stream'), file('huge.txt', 'text/plain', 1024 * 1024 + 1)])
    expect(Reader.pending).toEqual([])
    expect(state.attachments.value).toEqual([])
    expect(state.attachmentReads.value).toBe(0)
    expect(mocks.warning.mock.calls).toEqual([
      ['chat.attachment.unsupported:photo.txt'],
      ['chat.attachment.unsupported:archive.bin'],
      ['chat.attachment.tooLarge:huge.txt'],
    ])
  })

  it('rejects NUL content and continues to read the next file', async () => {
    const state = setup()
    const pending = state.addFiles([file('binary.txt'), file('empty.txt')])
    latestReader().finish('binary\0content')
    await Promise.resolve()
    latestReader().finish('')
    await pending
    expect(mocks.warning).toHaveBeenCalledExactlyOnceWith('chat.attachment.unsupported:binary.txt')
    expect(state.attachments.value).toEqual([expect.objectContaining({ name: 'empty.txt', content: '' })])
  })

  it.each(['error', 'throw'] as const)('reports a current read %s and removes its reader from cancellation', async (failure) => {
    const state = setup()
    Reader.throwOnRead = failure === 'throw'
    const pending = state.addFiles([file()])
    const reader = Reader.pending[0]
    reader?.fail()
    await pending
    state.cancelAttachmentReads()
    expect(reader?.abort.mock.calls ?? []).toHaveLength(0)
    expect(state.attachmentReads.value).toBe(0)
    expect(state.attachments.value).toEqual([])
    expect(mocks.warning).toHaveBeenCalledExactlyOnceWith('chat.attachment.readFailed:notes.txt')
  })

  it.each(['session', 'workspace', 'disposed'] as const)('discards late content after the %s context changes', async (field) => {
    const state = setup()
    const pending = state.addFiles([file(), file('queued.txt')])
    if (field === 'disposed') state.context.disposed = true
    else state.context[field] = 'other'
    latestReader().finish('stale')
    await pending
    expect(Reader.pending).toHaveLength(1)
    expect(state.attachments.value).toEqual([])
    expect(state.attachmentReads.value).toBe(0)
    expect(mocks.warning).not.toHaveBeenCalled()
  })

  it('suppresses read errors in a workspace that is no longer current', async () => {
    const state = setup()
    const pending = state.addFiles([file()])
    state.context.workspace = 'other'
    latestReader().fail()
    await pending
    expect(state.attachmentReads.value).toBe(0)
    expect(mocks.warning).not.toHaveBeenCalled()
  })

  it('invalidates an already resolved read before its continuation runs', async () => {
    const state = setup()
    const pending = state.addFiles([file(), file('queued.txt')])
    const reader = latestReader()
    reader.finish('late')
    state.cancelAttachmentReads()
    await pending
    expect(reader.abort).not.toHaveBeenCalled()
    expect(Reader.pending).toHaveLength(1)
    expect(state.attachments.value).toEqual([])
    expect(mocks.warning).not.toHaveBeenCalled()
  })

  it('aborts concurrent reads and keeps a new batch counted until it settles', async () => {
    const state = setup()
    const first = state.addFiles([file('first.txt')])
    const second = state.addFiles([file('second.txt')])
    const oldReaders = [...Reader.pending]
    expect(state.attachmentReads.value).toBe(2)
    state.cancelAttachmentReads()
    const current = state.addFiles([file('current.txt')])
    await Promise.all([first, second])
    expect(state.attachmentReads.value).toBe(1)
    for (const reader of oldReaders) {
      expect(reader.abort).toHaveBeenCalledOnce()
      reader.finish('stale')
    }
    latestReader().finish('current')
    await current
    state.cancelAttachmentReads()
    expect(latestReader().abort).not.toHaveBeenCalled()
    expect(state.attachments.value.map(attachment => attachment.name)).toEqual(['current.txt'])
    expect(state.attachmentReads.value).toBe(0)
    expect(mocks.warning).not.toHaveBeenCalled()
  })

  it('resets the file input after processing and supports an empty selection', async () => {
    const state = setup()
    const input = { files: [file()], value: 'notes.txt' }
    const pending = state.handleFileInputChange({ target: input } as unknown as Event)
    latestReader().finish('content')
    await pending
    expect(input.value).toBe('')
    await state.handleFileInputChange({ target: { files: null, value: '' } } as unknown as Event)
    const id = state.attachments.value[0]!.id
    state.removeAttachment('missing')
    expect(state.attachments.value).toHaveLength(1)
    state.removeAttachment(id)
    expect(state.attachments.value).toEqual([])
  })

  it.each([15999, 16000, 16001])('preserves prompt formatting and truncation at %i characters', async (length) => {
    const state = setup()
    state.inputText.value = '  question  '
    expect(state.buildComposerMessage()).toBe('question')
    const pending = state.addFiles([file('notes.txt', 'text/plain', 2048)])
    latestReader().finish('x'.repeat(length))
    await pending
    const content = 'x'.repeat(Math.min(length, 16000))
    const block = `notes.txt (text/plain, 2 KB)\n${content}${length >= 16000 ? '[truncated]' : ''}`
    expect(state.attachments.value[0]!.content).toBe(content)
    expect(state.buildComposerMessage()).toBe(`question\n\nAttachments\n${block}`)
    state.inputText.value = '   '
    expect(state.buildComposerMessage()).toBe(`Attachments\n${block}`)
    expect(state.formatBytes(1023)).toBe('1023 B')
    expect(state.formatBytes(1536)).toBe('2 KB')
  })
})
