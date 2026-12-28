import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { ChatMemorySource, ChatMessage } from '@/../shared/types'
import { useMessageActions } from './useMessageActions'

const mocks = vi.hoisted(() => ({
  store: {
    deleteMessage: vi.fn(), updateMessage: vi.fn(), regenerateFromMessage: vi.fn(),
    clearConversationMessages: vi.fn(), clearContext: vi.fn(),
  },
  session: { noteMessageDeleted: vi.fn(), noteMessagesDeleted: vi.fn(), noteSessionMessagesCleared: vi.fn() },
  confirm: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(),
  softForgetDoc: vi.fn(), push: vi.fn(),
}))
vi.mock('@/stores/chatStore', () => ({ useChatStore: () => mocks.store }))
vi.mock('@/stores/sessionStore', () => ({ useSessionStore: () => mocks.session }))
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ params: { workspaceId: 'w' } }), useRouter: () => ({ push: mocks.push }) }))
vi.mock('element-plus', () => ({ ElMessageBox: { confirm: mocks.confirm }, ElMessage: mocks }))
vi.mock('@/api/clients/memory-client', () => ({ memoryClient: { softForgetDoc: mocks.softForgetDoc } }))

const setup = () => {
  const owner = { epoch: 0, disposed: false }
  const chatState = {
    currentSessionId: 'a', currentWorkspaceId: 'w', isGenerating: false,
    messages: [{ id: 1, role: 'user', content: 'original' }] as ChatMessage[],
  } as Parameters<typeof useMessageActions>[0]['chatState']
  const actions = useMessageActions({
    chatState, inputText: ref(''), getSelectionEpoch: () => owner.epoch,
    isDisposed: () => owner.disposed, messageRoleLabel: role => role,
    scrollToBottom: vi.fn(), scrollToMessage: vi.fn(),
  })
  return { ...actions, chatState, owner }
}

beforeEach(() => vi.resetAllMocks())

describe('message actions and feedback', () => {
  it.each(['cancel', 'close'])('keeps destructive actions silent on %s', async (reason) => {
    const state = setup()
    mocks.confirm.mockRejectedValue(reason)
    await state.handleDeleteMsg(0)
    await state.handleClearConversation()
    await state.handleClearContext()
    await state.handleForgetMemory({ id: 'memory', text: 'fact' })
    expect(mocks.store.deleteMessage).not.toHaveBeenCalled()
    expect(mocks.store.clearConversationMessages).not.toHaveBeenCalled()
    expect(mocks.store.clearContext).not.toHaveBeenCalled()
    expect(mocks.softForgetDoc).not.toHaveBeenCalled()
    expect(mocks.error).not.toHaveBeenCalled()
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it.each(['persisted', 'unsynced'])('deletes the confirmed %s message by identity after its index changes', async (kind) => {
    const state = setup()
    if (kind === 'unsynced') delete state.chatState.messages[0]!.id
    let confirm!: () => void
    mocks.confirm.mockReturnValue(new Promise<void>(resolve => { confirm = resolve }))
    mocks.store.deleteMessage.mockResolvedValue(true)
    const pending = state.handleDeleteMsg(0)
    state.chatState.messages.unshift({ role: 'assistant', content: 'earlier' })
    confirm()
    await pending
    expect(mocks.store.deleteMessage).toHaveBeenCalledWith(1, 'w')
    expect(mocks.session.noteMessageDeleted.mock.calls).toEqual(kind === 'persisted' ? [['a']] : [])
    expect(mocks.success).toHaveBeenCalledWith(kind === 'persisted' ? 'chat.feedback.deletedMessage' : 'chat.feedback.deletedUnsynced')
  })

  it.each(['reselected', 'unmounted'])('discards confirmation after the panel is %s', async (reason) => {
    const state = setup()
    let confirm!: () => void
    mocks.confirm.mockReturnValue(new Promise<void>(resolve => { confirm = resolve }))
    const pending = state.handleDeleteMsg(0)
    if (reason === 'reselected') state.owner.epoch += 2
    else state.owner.disposed = true
    confirm()
    await pending
    expect(mocks.store.deleteMessage).not.toHaveBeenCalled()
  })

  it('saves and resends an edit while updating the source session count', async () => {
    const state = setup()
    mocks.store.updateMessage.mockResolvedValue(true)
    mocks.store.regenerateFromMessage.mockResolvedValue({ removed: 2, sent: true })
    state.startMessageEdit(0, state.chatState.messages[0]!)
    state.editingMessage.content = ' edited '
    await state.saveMessageEdit(true)
    expect(mocks.store.updateMessage).toHaveBeenCalledWith(0, 'edited', 'w')
    expect(mocks.store.regenerateFromMessage).toHaveBeenCalledWith(0, 'w')
    expect(mocks.session.noteMessagesDeleted).toHaveBeenCalledWith('a', 2)
    expect(state.editingMessage).toEqual({ index: -1, content: '', saving: false })
  })

  it('resends the edited message rather than whatever now occupies its old position', async () => {
    const state = setup()
    let saved!: (ok: boolean) => void
    mocks.store.updateMessage.mockReturnValueOnce(new Promise<boolean>(resolve => { saved = resolve }))
    mocks.store.regenerateFromMessage.mockResolvedValueOnce({ removed: 0, sent: false })
    state.startMessageEdit(0, state.chatState.messages[0]!)
    const pending = state.saveMessageEdit(true)
    state.chatState.messages.unshift({ role: 'user', content: 'Another message' })
    saved(true)
    await pending
    expect(mocks.store.regenerateFromMessage).toHaveBeenCalledWith(1, 'w')
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.warning).toHaveBeenCalledWith('chat.feedback.savedNotResent')
  })

  it('routes corrections and removes forgotten memory sources and matching trace entries', async () => {
    const state = setup()
    const source: ChatMemorySource = { id: 'memory', text: 'fact', traceId: 'turn', sessionId: 'a' }
    state.chatState.messages[0]!.memorySources = [source, { id: 'keep', text: 'other' }]
    state.chatState.messages[0]!.memory_trace = [{ doc: { id: 'memory' } }, { document_id: 'memory' }, { id: 'keep' }, null]
    state.handleCorrectMemory(source)
    expect(mocks.push).toHaveBeenCalledWith({ path: '/w/w/memory', query: { edit: 'memory' } })
    await state.handleForgetMemory(source)
    expect(mocks.softForgetDoc).toHaveBeenCalledWith('memory', { reason: 'chat_memory_feedback', turn_id: 'turn', session_id: 'a' })
    expect(state.chatState.messages[0]!.memorySources).toEqual([{ id: 'keep', text: 'other' }])
    expect(state.chatState.messages[0]!.memory_trace).toEqual([{ id: 'keep' }, null])
  })
})
