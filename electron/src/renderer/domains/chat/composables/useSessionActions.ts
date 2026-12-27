import { ref, type Ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'
import { useChatStore } from '@/stores/chatStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useI18n } from '@/i18n'
import type { ChatAttachment, ChatMessage } from '@/../shared/types'
import type { useSessionDrafts } from './useSessionDrafts'
import type { useSessionViewState } from './useSessionViewState'

type SessionActionsOptions = {
  chatState: ReturnType<typeof useChatStore>['state']
  inputText: Ref<string>
  attachments: Ref<ChatAttachment[]>
  sessionDrafts: Pick<ReturnType<typeof useSessionDrafts>, 'clearDraft'>
  sessionViewState: Pick<ReturnType<typeof useSessionViewState>, 'clearSession'>
  getSelectionEpoch: () => number
  advanceSelectionEpoch: () => number
  isDisposed: () => boolean
  closeQuickPanel: () => void
  showSessionRail: Ref<boolean>
  toggleSessionRail: () => void
  restoreSessionScroll: (sessionId: string) => unknown
}

export function useSessionActions({
  chatState,
  inputText,
  attachments,
  sessionDrafts,
  sessionViewState,
  getSelectionEpoch,
  advanceSelectionEpoch,
  isDisposed,
  closeQuickPanel,
  showSessionRail,
  toggleSessionRail,
  restoreSessionScroll,
}: SessionActionsOptions) {
  const chatStore = useChatStore()
  const sessionStore = useSessionStore()
  const workspaceStore = useWorkspaceStore()
  const { t } = useI18n()
  const route = useRoute()
  const router = useRouter()
  const isCreatingSession = ref(false)

  const chatRouteForSession = (sessionId?: string, workspaceIdOverride?: string) => {
    const workspaceId = workspaceIdOverride || String(route.params.workspaceId || chatState.currentWorkspaceId || 'default')
    return sessionId && sessionId !== 'default'
      ? `/w/${encodeURIComponent(workspaceId)}/chat/${encodeURIComponent(sessionId)}`
      : `/w/${encodeURIComponent(workspaceId)}/chat`
  }

  const sessionWorkspaceId = (sessionId: string) =>
    sessionStore.sessions.find((session) => session.id === sessionId)?.workspace_id || chatState.currentWorkspaceId || workspaceStore.activeWorkspaceId || 'default'

  const syncActiveWorkspaceForSessionView = async (workspaceId: string) => {
    if (workspaceStore.activeWorkspaceId === workspaceId) return
    await workspaceStore.setActiveWorkspaceSynced(workspaceId)
    await sessionStore.loadSessions()
  }

  const handleCreateSession = async () => {
    if (isCreatingSession.value) return
    isCreatingSession.value = true
    let selectionEpoch = advanceSelectionEpoch()
    try {
      const workspaceId = workspaceStore.activeWorkspaceId || chatState.currentWorkspaceId || 'default'
      const session = await sessionStore.createSession(t('chat.feedback.newSession', {
        time: new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
      }))
      if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
      sessionStore.setActiveSession(session.id)
      selectionEpoch = getSelectionEpoch()
      chatStore.clearLocalMessages()
      chatStore.setWorkspaceContext(workspaceId, session.id)
      inputText.value = ''
      attachments.value = []
      closeQuickPanel()
      if (!showSessionRail.value) {
        toggleSessionRail()
      }
      try {
        await chatStore.loadHistory(session.id, workspaceId)
      } catch (historyError) {
        if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
        console.debug('[ChatPanel] new session history is not ready yet:', historyError)
        chatStore.clearLocalMessages()
        chatStore.setWorkspaceContext(workspaceId, session.id)
      }
      if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
      await router.replace(chatRouteForSession(session.id))
      if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
      restoreSessionScroll(session.id)
      ElMessage.success(t('chat.feedback.sessionCreated'))
    } catch (error) {
      console.warn('[ChatPanel] failed to create session:', error)
      const message = error instanceof Error && error.message ? error.message : t('chat.feedback.backendHint')
      ElMessage.error(t('chat.feedback.createFailed', { message }))
    } finally {
      isCreatingSession.value = false
    }
  }

  const handleSelectSession = async (sessionId: string) => {
    if (!sessionId || sessionId === sessionStore.activeSessionId) return
    const selectedSession = sessionStore.sessions.find((session) => session.id === sessionId)
    const targetWorkspaceId = selectedSession?.workspace_id || chatState.currentWorkspaceId || 'default'
    sessionStore.setActiveSession(sessionId)
    let selectionEpoch = getSelectionEpoch()
    const workspaceChanged = workspaceStore.activeWorkspaceId !== targetWorkspaceId
    chatStore.clearLocalMessages()
    chatStore.setWorkspaceContext(targetWorkspaceId, sessionId)
    await syncActiveWorkspaceForSessionView(targetWorkspaceId)
    const expectedEpoch = selectionEpoch + Number(workspaceChanged)
    if (
      isDisposed()
      || sessionStore.activeSessionId !== sessionId
      || workspaceStore.activeWorkspaceId !== targetWorkspaceId
      || expectedEpoch !== getSelectionEpoch()
    ) return
    selectionEpoch = getSelectionEpoch()
    await router.replace(chatRouteForSession(sessionId, targetWorkspaceId))
    if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
    try {
      await chatStore.loadHistory(sessionId, targetWorkspaceId)
    } catch (error) {
      if (isDisposed() || selectionEpoch !== getSelectionEpoch()) return
      console.warn('[ChatPanel] failed to load session history:', error)
      ElMessage.error(t('chat.feedback.loadSessionFailed'))
    }
    if (!isDisposed() && selectionEpoch === getSelectionEpoch()) restoreSessionScroll(sessionId)
  }

  const handleTogglePin = async (sessionId: string, pinned: boolean) => {
    try {
      await sessionStore.updateSession(sessionId, { pinned }, sessionWorkspaceId(sessionId))
    } catch (error) {
      console.warn('[ChatPanel] failed to update session pin:', error)
      ElMessage.error(t('chat.feedback.pinFailed'))
    }
  }

  const handleRenameSession = async (sessionId: string, title: string) => {
    try {
      await sessionStore.updateSession(sessionId, { title }, sessionWorkspaceId(sessionId))
    } catch (error) {
      console.warn('[ChatPanel] failed to rename session:', error)
      ElMessage.error(t('chat.feedback.renameFailed'))
    }
  }

  const handleArchiveSession = async (sessionId: string, archived: boolean) => {
    try {
      await sessionStore.updateSession(sessionId, { archived }, sessionWorkspaceId(sessionId))
      if (archived && sessionId === sessionStore.activeSessionId) {
        const nextSession = sessionStore.sessions.find((session) => !session.archived && session.id !== sessionId)
        if (nextSession) {
          await handleSelectSession(nextSession.id)
        } else {
          await handleCreateSession()
        }
      }
    } catch (error) {
      console.warn('[ChatPanel] failed to archive session:', error)
      ElMessage.error(archived ? t('chat.feedback.archiveFailed') : t('chat.feedback.restoreFailed'))
    }
  }

  const handleCreateBranch = async (_index: number, message: ChatMessage) => {
    if (chatState.isGenerating) return
    const messageId = Number(message.id)
    if (!Number.isInteger(messageId)) {
      ElMessage.warning(t('chat.feedback.branchBlocked'))
      return
    }
    const sourceSession = sessionStore.activeSession
    const sourceSessionId = sourceSession?.id || chatState.currentSessionId
    const workspaceId = sourceSession?.workspace_id || chatState.currentWorkspaceId || 'default'
    let selectionEpoch = advanceSelectionEpoch()
    const isCurrentSelection = () => !isDisposed() && selectionEpoch === getSelectionEpoch()
      && workspaceId === (workspaceStore.activeWorkspaceId || chatState.currentWorkspaceId || 'default')
    try {
      const branch = await sessionStore.branchSession(
        sourceSessionId,
        messageId,
        `${sourceSession?.title || t('chat.feedback.currentSession')} · ${t('chat.feedback.branch')}`,
        workspaceId,
      )
      if (!isCurrentSelection()) return
      sessionStore.setActiveSession(branch.id)
      selectionEpoch = getSelectionEpoch()
      chatStore.clearLocalMessages()
      chatStore.setWorkspaceContext(workspaceId, branch.id)
      await router.replace(chatRouteForSession(branch.id, workspaceId))
      if (!isCurrentSelection()) return
      await chatStore.loadHistory(branch.id, workspaceId)
      if (!isCurrentSelection()) return
      restoreSessionScroll(branch.id)
      ElMessage.success(t('chat.feedback.branchCreated'))
    } catch (error) {
      if (!isCurrentSelection()) return
      console.warn('[ChatPanel] failed to create session branch:', error)
      ElMessage.error(t('chat.feedback.branchFailed'))
    }
  }

  const handleDeleteSession = async (sessionId: string) => {
    const wasActive = sessionId === sessionStore.activeSessionId
    try {
      await ElMessageBox.confirm(t('chat.feedback.deleteSessionHint'), t('chat.feedback.deleteSessionTitle'), {
        confirmButtonText: t('chat.feedback.deleteSessionTitle'),
        cancelButtonText: t('common.cancel'),
        type: 'warning',
        confirmButtonClass: 'el-button--danger',
      })
      await sessionStore.deleteSession(sessionId, sessionWorkspaceId(sessionId))
      sessionDrafts.clearDraft(sessionId)
      sessionViewState.clearSession(sessionId)
      if (wasActive) {
        const nextSession = sessionStore.activeSession
        if (nextSession) {
          const nextWorkspaceId = nextSession.workspace_id || workspaceStore.activeWorkspaceId || 'default'
          await syncActiveWorkspaceForSessionView(nextWorkspaceId)
          chatStore.setWorkspaceContext(nextWorkspaceId, nextSession.id)
          await router.replace(chatRouteForSession(nextSession.id, nextWorkspaceId))
          await chatStore.loadHistory(nextSession.id, nextWorkspaceId)
        } else {
          const workspaceId = workspaceStore.activeWorkspaceId || chatState.currentWorkspaceId || 'default'
          chatStore.clearLocalMessages()
          chatStore.setWorkspaceContext(workspaceId, 'default')
          await router.replace(chatRouteForSession(undefined, workspaceId))
        }
      }
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      console.warn('[ChatPanel] failed to delete session:', error)
      ElMessage.error(t('chat.feedback.deleteSessionFailed'))
    }
  }

  return {
    isCreatingSession,
    handleCreateSession,
    handleSelectSession,
    handleTogglePin,
    handleRenameSession,
    handleArchiveSession,
    handleCreateBranch,
    handleDeleteSession,
  }
}
