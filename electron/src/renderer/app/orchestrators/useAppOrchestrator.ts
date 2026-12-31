import { logger } from '@/logger'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useChatStore } from '@/stores/chatStore'
import { useCompanionStore } from '@/stores/companionStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useCompanionRuntimeBridge } from '../composables/useCompanionRuntimeBridge'

export function useAppOrchestrator() {
  const router = useRouter()
  const route = useRoute()
  const workspaceStore = useWorkspaceStore()
  const sessionStore = useSessionStore()
  const companionStore = useCompanionStore()
  const chatStore = useChatStore()
  const { applyActiveCompanionRuntime, handleCompanionChange: updateCompanionBinding, syncCompanionIdleProfile } = useCompanionRuntimeBridge()
  const routeWorkspaceId = computed(() => String(route.params.workspaceId || 'default'))
  const routeSessionId = computed(() => typeof route.params.sessionId === 'string' ? route.params.sessionId : '')
  const loadedWorkspaceId = ref('')
  const failedWorkspaceRoute = ref('')
  const failedWorkspaceReason = ref<'activation' | 'sessions' | 'session-not-found'>('activation')
  const workspaceRouteReady = computed(() => loadedWorkspaceId.value === routeWorkspaceId.value
    && workspaceStore.activeWorkspaceId === routeWorkspaceId.value)
  let disposed = false
  let workspacesReady = false
  let initialized = false
  let workspaceChange = 0
  let lastReadyRoute = ''
  const ownsWorkspaceChange = (change: number) => !disposed && change === workspaceChange

  onBeforeUnmount(() => {
    disposed = true
    workspaceChange++
  })

  const runRecoverableTask = async (label: string, task: () => Promise<unknown> | unknown) => {
    try {
      await task()
    } catch (error) {
      logger.warn(`[AppOrchestrator] ${label} failed`, error)
    }
  }

  const markRouteFailed = (reason: typeof failedWorkspaceReason.value) => {
    failedWorkspaceReason.value = reason
    failedWorkspaceRoute.value = route.fullPath
  }

  const ownsRouteSession = (workspaceId: string) => sessionStore.sessions.some(session =>
    session.id === routeSessionId.value && session.workspace_id === workspaceId,
  )

  const openRouteSession = (workspaceId: string, loadCurrent = false) => {
    const requestedSession = routeSessionId.value
    const changed = requestedSession && requestedSession !== sessionStore.activeSessionId
    if (changed) sessionStore.setActiveSession(requestedSession)
    const sessionId = sessionStore.activeSession?.id
    if ((loadCurrent || changed) && sessionId) {
      void runRecoverableTask('load chat history', () => chatStore.loadHistory(sessionId, workspaceId))
    }
  }

  const completeRoute = async (workspaceId: string, change: number) => {
    const attemptedRoute = route.fullPath
    const routeNeedsSession = route.name === 'chat' || Boolean(routeSessionId.value)
    let sessionsLoaded = false
    const sessionsTask = runRecoverableTask('load sessions from workspace route', async () => {
      await sessionStore.loadSessions()
      sessionsLoaded = true
    })

    // Settings and operational panels do not need the chat session list to paint.
    // Keep refreshing it in the background so returning to chat stays warm, while
    // avoiding a full /api/sessions?scope=all round trip on every panel switch.
    if (routeNeedsSession) await sessionsTask
    else void sessionsTask.then(() => {
      if (ownsWorkspaceChange(change) && sessionsLoaded && route.name !== 'chat') openRouteSession(workspaceId, true)
    })

    if (!ownsWorkspaceChange(change)) return
    if (routeSessionId.value && (!sessionsLoaded || !ownsRouteSession(workspaceId))) {
      markRouteFailed(sessionsLoaded ? 'session-not-found' : 'sessions')
      return
    }
    if (routeNeedsSession) openRouteSession(workspaceId, true)
    if (failedWorkspaceRoute.value === attemptedRoute || failedWorkspaceRoute.value === route.fullPath) failedWorkspaceRoute.value = ''
    lastReadyRoute = route.fullPath
    loadedWorkspaceId.value = workspaceId
    initialized = true
    document.documentElement.dataset['yuizakiAppReady'] = 'true'
  }

  const synchronizeRouteWorkspace = async (change: number) => {
    const workspaceId = routeWorkspaceId.value
    if (!workspaceStore.workspaces.some(workspace => workspace.id === workspaceId)) {
      if (workspaceStore.syncError) {
        markRouteFailed('activation')
        return
      }
      const fallback = workspaceStore.workspaces.find(workspace => workspace.id === 'default')
        ?? workspaceStore.workspaces[0]
      await router.replace(`/w/${encodeURIComponent(fallback?.id ?? 'default')}/chat`)
      return
    }
    try {
      await workspaceStore.setActiveWorkspaceSynced(workspaceId)
    } catch (error) {
      if (!ownsWorkspaceChange(change)) return
      logger.warn('[AppOrchestrator] workspace activation could not be confirmed', error)
      // Failure of the recovery navigation must not replace the initial retry target.
      if (route.fullPath !== lastReadyRoute || !failedWorkspaceRoute.value) markRouteFailed('activation')
      if (lastReadyRoute && lastReadyRoute !== route.fullPath) {
        await router.replace(lastReadyRoute)
      }
      return
    }
    if (!ownsWorkspaceChange(change)) return
    const companionId = workspaceStore.activeWorkspace.companion_profile_id || 'default'
    const needsFullProjection = !initialized || companionId !== companionStore.activeCompanionId
    if (companionId !== companionStore.activeCompanionId) companionStore.setActiveCompanion(companionId)
    void runRecoverableTask('refresh companion for confirmed workspace', needsFullProjection
      ? applyActiveCompanionRuntime : syncCompanionIdleProfile)
    await completeRoute(workspaceId, change)
  }

  const activateRouteWorkspace = () => {
    loadedWorkspaceId.value = ''
    const change = ++workspaceChange
    return runRecoverableTask('synchronize workspace route', () => synchronizeRouteWorkspace(change))
  }
  const retryWorkspaceNavigation = async () => {
    const target = failedWorkspaceRoute.value
    if (!target) return
    const retrySession = failedWorkspaceReason.value !== 'activation'
    failedWorkspaceRoute.value = ''
    const previousRoute = route.fullPath
    const previousWorkspaceId = routeWorkspaceId.value
    if (workspaceStore.syncError) await runRecoverableTask('reload workspaces before retry', workspaceStore.syncFromBackend)
    if (disposed || route.fullPath !== previousRoute) return
    if (target !== route.fullPath) await router.push(target)
    if (route.fullPath === target && previousWorkspaceId === routeWorkspaceId.value && !workspaceRouteReady.value) {
      if (retrySession && workspaceStore.activeWorkspaceId === previousWorkspaceId) {
        await completeRoute(previousWorkspaceId, ++workspaceChange)
      } else await activateRouteWorkspace()
    }
  }

  watch(() => route.fullPath, () => {
    if (workspaceRouteReady.value) lastReadyRoute = route.fullPath
  })
  watch([routeWorkspaceId, routeSessionId], ([workspaceId, sessionId], [previousWorkspace]) => {
    if (!workspacesReady) return
    if (workspaceId !== previousWorkspace) {
      void activateRouteWorkspace()
      return
    }
    if (!workspaceRouteReady.value) {
      if (failedWorkspaceRoute.value && failedWorkspaceReason.value !== 'activation'
        && workspaceStore.activeWorkspaceId === workspaceId) {
        failedWorkspaceRoute.value = ''
        void completeRoute(workspaceId, ++workspaceChange)
      }
      return
    }
    if (!sessionId) return
    if (ownsRouteSession(workspaceId)) openRouteSession(workspaceId)
    else {
      loadedWorkspaceId.value = ''
      void completeRoute(workspaceId, ++workspaceChange)
    }
  }, { flush: 'sync' })

  onMounted(async () => {
    chatStore.initChatStore()
    await Promise.all([
      runRecoverableTask('load companions', companionStore.loadCompanions),
      runRecoverableTask('sync workspaces', workspaceStore.syncFromBackend),
    ])
    if (disposed) return
    workspacesReady = true
    await activateRouteWorkspace()
  })

  watch(
    () => [workspaceStore.activeWorkspaceId, sessionStore.activeSessionId],
    ([workspaceId, sessionId]) => {
      chatStore.setWorkspaceContext(String(workspaceId || 'default'), String(sessionId || 'default'))
    },
    { immediate: true, flush: 'sync' },
  )

  watch(
    () => workspaceStore.activeWorkspace.companion_profile_id || 'default',
    async (companionId) => {
      if (workspaceRouteReady.value && companionId !== companionStore.activeCompanionId) {
        companionStore.setActiveCompanion(companionId)
        await runRecoverableTask('apply companion runtime after workspace profile change', applyActiveCompanionRuntime)
      }
    },
  )

  return {
    workspaceRouteReady,
    failedWorkspaceRoute,
    failedWorkspaceReason,
    retryWorkspaceNavigation,
    handleCompanionChange: (companionId: string) => workspaceRouteReady.value ? updateCompanionBinding(companionId) : undefined,
  }
}
