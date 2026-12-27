import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, reactive, ref } from 'vue'
import type { ChatMessage } from '@/../shared/types'
import { useChatTranslation } from './useChatTranslation'

const mocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('element-plus', () => ({ ElMessage: mocks }))
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

const scopes: ReturnType<typeof effectScope>[] = []
const setup = () => {
  const context = reactive({ sessionId: 'session-a', workspaceId: 'workspace-a', target: 'ja', disposed: false })
  const inputText = ref(' original ')
  const messages = ref<ChatMessage[]>([{ role: 'assistant', content: 'message' }])
  const translateText = vi.fn<(text: string, target: string) => Promise<string>>()
  const scope = effectScope()
  scopes.push(scope)
  const translation = scope.run(() => useChatTranslation({
    inputText,
    sessionId: () => context.sessionId,
    workspaceId: () => context.workspaceId,
    target: () => context.target,
    messages: () => messages.value,
    isDisposed: () => context.disposed,
    translateText,
  }))!
  return { ...translation, context, inputText, messages, translateText }
}
const deferred = () => {
  let resolve!: (value: string) => void
  let reject!: (error: Error) => void
  const promise = new Promise<string>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

beforeEach(() => vi.clearAllMocks())
afterEach(() => {
  scopes.splice(0).forEach(scope => scope.stop())
  vi.restoreAllMocks()
})

describe('chat translation', () => {
  it('translates trimmed composer text, reports success, and skips blank input and empty results', async () => {
    const state = setup()
    expect(state.translationDialogTitle.value).toBe('chat.dialog.translationTitle')
    const pending = deferred()
    state.translateText.mockReturnValueOnce(pending.promise)
    const request = state.translateComposerInput()
    expect(state.composerTranslating.value).toBe(true)
    expect(state.translateText).toHaveBeenCalledWith('original', 'ja')
    pending.resolve('translated')
    await request
    expect(state.inputText.value).toBe('translated')
    expect(state.composerTranslating.value).toBe(false)
    expect(mocks.success).toHaveBeenCalledWith('chat.translation.done')
    state.translateText.mockResolvedValueOnce('')
    await state.translateComposerInput()
    expect(state.inputText.value).toBe('translated')
    expect(mocks.success).toHaveBeenCalledTimes(1)
    state.inputText.value = ' '
    await state.translateComposerInput()
    await state.handleTranslateMessage({ role: 'assistant', content: ' ' }, 0)
    expect(state.translateText).toHaveBeenCalledTimes(2)
  })

  it('invalidates composer revisions even when the draft is restored', async () => {
    const state = setup()
    const pending = deferred()
    state.translateText.mockReturnValueOnce(pending.promise)
    const request = state.translateComposerInput()
    state.inputText.value = 'edited'
    state.inputText.value = ' original '
    pending.resolve('stale')
    await request
    expect(state.inputText.value).toBe(' original ')
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it('keeps the newest composer request busy when an older request settles', async () => {
    const state = setup()
    const old = deferred()
    const current = deferred()
    state.translateText.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const first = state.translateComposerInput()
    const second = state.translateComposerInput()
    old.resolve('old')
    await first
    expect(state.composerTranslating.value).toBe(true)
    expect(state.inputText.value).toBe(' original ')
    current.resolve('current')
    await second
    expect(state.inputText.value).toBe('current')
    expect(state.composerTranslating.value).toBe(false)
  })

  it.each(['sessionId', 'workspaceId', 'target'] as const)('synchronously invalidates both requests across a %s round trip', async (key) => {
    const state = setup()
    const composer = deferred()
    const message = deferred()
    state.translateText.mockReturnValueOnce(composer.promise).mockReturnValueOnce(message.promise)
    const requests = [state.translateComposerInput(), state.handleTranslateMessage(state.messages.value[0]!, 0)]
    const original = state.context[key]
    state.context[key] = 'changed'
    expect(state.composerTranslating.value).toBe(false)
    expect(state.messageTranslatingIndex.value).toBeNull()
    expect(state.translationSource.value).toBeNull()
    state.context[key] = original
    composer.resolve('stale composer')
    message.resolve('stale message')
    await Promise.all(requests)
    expect(state.inputText.value).toBe(' original ')
    expect(state.translationResult.value).toBe('')
    expect(state.translationDialogVisible.value).toBe(false)
  })

  it('opens the message dialog and appends its result to trimmed input', async () => {
    const state = setup()
    const pending = deferred()
    state.translateText.mockReturnValueOnce(pending.promise)
    const request = state.handleTranslateMessage(state.messages.value[0]!, 0)
    expect(state.messageTranslatingIndex.value).toBe(0)
    expect(state.translationDialogTitle.value).toBe('chat.dialog.translationTitle · ja')
    await state.handleTranslateMessage(state.messages.value[0]!, 0)
    expect(state.translateText).toHaveBeenCalledTimes(1)
    pending.resolve('translated message')
    await request
    expect(state.messageTranslatingIndex.value).toBeNull()
    expect(state.translationDialogVisible.value).toBe(true)
    state.applyTranslationToInput()
    expect(state.inputText.value).toBe('original\ntranslated message')
    expect(state.translationDialogVisible.value).toBe(false)
    state.inputText.value = ' '
    state.applyTranslationToInput()
    expect(state.inputText.value).toBe('translated message')
  })

  it('preserves the default dialog target and empty-result dialog behavior', async () => {
    const state = setup()
    state.context.target = ''
    state.translateText.mockResolvedValueOnce('')
    await state.handleTranslateMessage(state.messages.value[0]!, 0)
    expect(state.translateText).toHaveBeenCalledWith('message', '')
    expect(state.translationDialogTitle.value).toBe('chat.dialog.translationTitle · zh-CN')
    expect(state.translationDialogVisible.value).toBe(true)
    state.applyTranslationToInput()
    expect(state.inputText.value).toBe(' original ')
    expect(state.translationDialogVisible.value).toBe(true)
  })

  it.each(['edit', 'remove', 'replace'] as const)('invalidates a pending message after source %s and protects a newer request', async (change) => {
    const state = setup()
    const old = deferred()
    const current = deferred()
    const source = state.messages.value[0]!
    state.translateText.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const first = state.handleTranslateMessage(source, 0)
    if (change === 'edit') {
      source.content = 'edited'
      source.content = 'message'
    } else if (change === 'remove') {
      state.messages.value.pop()
      state.messages.value.push(source)
    } else {
      state.messages.value = [{ ...source }]
    }
    expect(state.messageTranslatingIndex.value).toBeNull()
    expect(state.translationSource.value).toBeNull()
    const second = state.handleTranslateMessage(state.messages.value[0]!, 0)
    old.resolve('stale')
    await first
    expect(state.translationResult.value).toBe('')
    expect(state.messageTranslatingIndex.value).toBe(0)
    current.resolve('current')
    await second
    expect(state.translationResult.value).toBe('current')
  })

  it.each(['sessionId', 'workspaceId', 'target', 'content', 'disposed'] as const)('prevents applying a message result after %s changes', async (key) => {
    const state = setup()
    state.translateText.mockResolvedValueOnce('translated')
    await state.handleTranslateMessage(state.messages.value[0]!, 0)
    if (key === 'content') state.messages.value[0]!.content = 'edited'
    else if (key === 'disposed') state.context.disposed = true
    else state.context[key] = 'changed'
    state.applyTranslationToInput()
    expect(state.inputText.value).toBe(' original ')
    if (key !== 'disposed') {
      expect(state.translationDialogVisible.value).toBe(false)
      expect(state.translationResult.value).toBe('')
    }
  })

  it.each(['composer', 'message'] as const)('reports current %s failures and suppresses stale or disposed failures', async (kind) => {
    const state = setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const start = () => kind === 'composer'
      ? state.translateComposerInput()
      : state.handleTranslateMessage(state.messages.value[0]!, 0)
    const error = new Error('failed')
    state.translateText.mockRejectedValueOnce(error)
    await start()
    expect(mocks.error).toHaveBeenCalledWith('chat.translation.failed')
    expect(warn).toHaveBeenCalledWith(`[ChatPanel] failed to translate ${kind}:`, error)
    for (const invalidation of ['context', 'dispose']) {
      const pending = deferred()
      state.translateText.mockReturnValueOnce(pending.promise)
      const request = start()
      if (invalidation === 'context') state.context.target = 'changed'
      else {
        state.context.disposed = true
        state.cancelPendingTranslations()
      }
      pending.reject(error)
      await request
    }
    expect(mocks.error).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('discards successful requests after disposal', async () => {
    const state = setup()
    const composer = deferred()
    const message = deferred()
    state.translateText.mockReturnValueOnce(composer.promise).mockReturnValueOnce(message.promise)
    const requests = [state.translateComposerInput(), state.handleTranslateMessage(state.messages.value[0]!, 0)]
    state.context.disposed = true
    state.cancelPendingTranslations()
    composer.resolve('stale')
    message.resolve('stale')
    await Promise.all(requests)
    expect(state.inputText.value).toBe(' original ')
    expect(state.translationResult.value).toBe('')
    expect(state.translationDialogVisible.value).toBe(false)
    expect(mocks.success).not.toHaveBeenCalled()
  })
})
