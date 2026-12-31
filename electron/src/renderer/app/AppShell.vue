<template>
  <div class="yuizaki-bg" :class="{ 'browser-mode': !isElectronPanel }" :style="browserWallpaperStyle">
    <div v-if="orchestrator.failedWorkspaceRoute.value" class="navigation-progress" role="alert">
      {{ t(orchestrator.failedWorkspaceReason.value === 'session-not-found'
        ? 'dialogs.workspace.sessionNotFound'
        : orchestrator.failedWorkspaceReason.value === 'sessions' ? 'chat.feedback.loadSessionFailed' : 'dialogs.workspace.switchFailed') }}
      <button type="button" @click="orchestrator.retryWorkspaceNavigation">{{ t('ui.retry') }}</button>
      <router-link v-if="orchestrator.failedWorkspaceReason.value !== 'activation'" :to="`/w/${encodeURIComponent(activeWorkspace.id)}/chat`">
        {{ t('navigation.chat.title') }}
      </router-link>
      <router-link v-else-if="!orchestrator.workspaceRouteReady.value && activeTab !== 'settings'" :to="`/w/${encodeURIComponent(activeWorkspace.id)}/settings`">
        {{ t('navigation.settings.title') }}
      </router-link>
    </div>
    <div v-else-if="pendingNavigation || !orchestrator.workspaceRouteReady.value" class="navigation-progress" role="status" aria-live="polite">{{ t('ui.loading') }}</div>
    <AppSidebar :workspace-ready="orchestrator.workspaceRouteReady.value" />
    <div class="shell-content">
      <keep-alive :max="1">
        <BrowserStageView
          v-if="activeTab === 'chat' && orchestrator.workspaceRouteReady.value"
          :key="activeWorkspace.id"
          :current-wallpaper="currentWallpaper"
        >
          <template #status>
            <div v-if="workspaceSaveError || workspaceSyncError" role="status" aria-live="polite" class="workspace-save-status">
              <span>{{ workspaceSaveError || workspaceSyncError }}</span>
              <button v-if="['conflict', 'failed'].includes(workspaceStore.contextSaveStatus[activeWorkspace.id] || '')" type="button" @click="workspaceStore.retryContextSave(activeWorkspace.id)">{{ t('settings.status.retrySave') }}</button>
            </div>
          </template>
        </BrowserStageView>
      </keep-alive>

      <div v-if="panelShellMounted" v-show="activeTab !== 'chat'" class="shell cherry-shell">
        <section class="main" :class="{ 'wallpaper-on': wallpaperMode }">
          <div class="wallpaper-layer" :style="{ backgroundImage: `url(${currentWallpaper})` }"></div>
          <div class="wallpaper-blur" :style="{ backgroundImage: `url(${currentWallpaper})` }"></div>
          <div class="wallpaper-mask"></div>
          <div class="content-frame">
            <AppTopbar
              :companion-id="activeWorkspace.companion_profile_id || companionStore.activeCompanionId"
              :companions="orchestrator.workspaceRouteReady.value ? companionOptions : []"
              :title="activeModuleTitle"
              :companion-state="companionRuntime.presentationState.value"
              :companion-state-label="companionStateLabel"
              :is-electron-panel="windowControlsCapability.available"
              :notification-count="notifications.length"
              @toggle-notifications="showNotifPanel = !showNotifPanel"
              @minimize="minimize"
              @maximize="maximize"
              @close="close"
              @change-companion="handleCompanionChange"
            />

            <div v-if="workspaceSaveError || workspaceSyncError" role="status" aria-live="polite" class="workspace-save-status">
              <span>{{ workspaceSaveError || workspaceSyncError }}</span>
              <button v-if="['conflict', 'failed'].includes(workspaceStore.contextSaveStatus[activeWorkspace.id] || '')" type="button" @click="workspaceStore.retryContextSave(activeWorkspace.id)">{{ t('settings.status.retrySave') }}</button>
            </div>
            <main class="app-main panel-mode">
              <div
                class="view-host"
                data-testid="route-view"
                :data-route-name="activeTab"
              >
                <router-view v-slot="{ Component, route }">
                  <keep-alive :max="12">
                    <component :is="Component" v-if="Component && route.name !== 'chat' && (orchestrator.workspaceRouteReady.value || canOpenRecoveryPanel)" :key="`${route.params.workspaceId || 'default'}:${String(route.name)}`" class="view-component" />
                  </keep-alive>
                </router-view>
              </div>
            </main>
          </div>
        </section>
      </div>
    </div>

    <GlobalDialogs :workspace-ready="orchestrator.workspaceRouteReady.value" />

    <Teleport to="body">
      <div v-if="showShortcuts" class="shortcuts-overlay" @click="showShortcuts = false">
        <div class="shortcuts-modal" @click.stop>
          <h3>{{ t('shell.shortcuts.title') }}</h3>
          <div v-for="shortcut in shortcuts" :key="shortcut.key" class="shortcut-item">
            <kbd>{{ shortcut.key }}</kbd>
            <span>{{ shortcut.desc }}</span>
          </div>
        </div>
      </div>
    </Teleport>

    <Teleport to="body">
      <div v-if="showNotifPanel" class="shortcuts-overlay" @click="showNotifPanel = false">
        <div class="shortcuts-modal" @click.stop>
          <h3>{{ t('shell.notifications.title') }}</h3>
          <div v-if="!notifications.length" class="empty-notice">{{ t('shell.notifications.empty') }}</div>
          <div v-for="notification in notifications" :key="notification.id" class="shortcut-item">
            <span>{{ notification.text }}</span>
            <span class="notice-time">{{ notification.time }}</span>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { yuizakiConfig } from '@/config/yuizaki'
import { getSocketClient, SocketEvents } from '@/net/socketClient'
import { useChatStore } from '@/stores/chatStore'
import { useCompanionStore } from '@/stores/companionStore'
import { useDialogStore, isPermissionRequestPayload } from '@/stores/dialogStore'
import { useSystemStore } from '@/stores/systemStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useSettingsStore } from '@/state/settingsStore'
import { useInputBindingsStore } from '@/state/inputBindingsStore'
import { acceleratorMatchesKeyboardEvent, type KeyboardShortcutAction } from '@/../shared/input-bindings'
import { syncLocaleFromSettings, t } from '@/i18n'
import { logger } from '@/logger'
import { describeFailure } from '@/shared/errors/describe-error'
import { enabledNavigationModules, isPanelKey, type NavigationModuleId } from '@/navigation/modules'
import AppSidebar from './AppSidebar.vue'
import AppTopbar from './AppTopbar.vue'
import BrowserStageView from './BrowserStageView.vue'
import GlobalDialogs from './components/dialogs/GlobalDialogs.vue'
import { useAppOrchestrator } from './orchestrators/useAppOrchestrator'
import { useVoiceConversationBridge } from './composables/useVoiceConversationBridge'
import { useCompanionRuntimeBridge } from './composables/useCompanionRuntimeBridge'
import { useClientPerformanceMetrics } from './composables/useClientPerformanceMetrics'
import { publishCompanionRuntimeEvent } from './runtime/companionRuntime'
import { createAppRuntimeTeardown } from './runtime/appRuntimeTeardown'
import { createVisualCaptureRuntime } from './runtime/visualCaptureRuntime'
import { petControl } from '@/utils/petControl'
import { useUiCapabilities } from './composables/useUiCapabilities'

const uiCapabilities = useUiCapabilities()
const systemStore = useSystemStore()
const workspaceStore = useWorkspaceStore()
const companionStore = useCompanionStore()
const dialogStore = useDialogStore()
const settingsStore = useSettingsStore()
const inputBindingsStore = useInputBindingsStore()
const chatStore = useChatStore()
const orchestrator = useAppOrchestrator()
const companionRuntime = useCompanionRuntimeBridge()
useVoiceConversationBridge()
useClientPerformanceMetrics()
const route = useRoute()
const router = useRouter()
const petApi = window.petApi
const pendingNavigation = ref('')
const stopNavigationStart = router.beforeEach((to) => { pendingNavigation.value = to.fullPath })
const stopNavigationEnd = router.afterEach((to) => {
  if (pendingNavigation.value === to.fullPath) pendingNavigation.value = ''
})
const stopNavigationError = router.onError((_error, to) => {
  if (pendingNavigation.value === to.fullPath) pendingNavigation.value = ''
})
onUnmounted(() => {
  stopNavigationStart()
  stopNavigationEnd()
  stopNavigationError()
})

const activeTab = computed<NavigationModuleId>(() => {
  const segments = route.path.replace(/^\//, '').split('/')
  return (segments[2] || 'chat') as NavigationModuleId
})

// Keep the panel cache alive across chat navigation; mount it on first use.
const panelShellMounted = ref(activeTab.value !== 'chat')
watch(activeTab, (tab) => { if (tab !== 'chat') panelShellMounted.value = true })

const activeWorkspace = computed(() => workspaceStore.activeWorkspace)
// Keep global recovery controls reachable without mounting another workspace's panels.
const canOpenRecoveryPanel = computed(() => Boolean(orchestrator.failedWorkspaceRoute.value)
  && (activeTab.value === 'settings' || activeTab.value === 'infrastructure')
  && String(route.params.workspaceId || 'default') === activeWorkspace.value.id)
const workspaceSaveError = computed(() => {
  const status = workspaceStore.contextSaveStatus[activeWorkspace.value.id]
  if (status !== 'conflict' && status !== 'failed') return ''
  const labels = { conflict: t('shell.workspaceSave.conflict'), failed: t('shell.workspaceSave.failed') }
  return describeFailure(workspaceStore.contextSaveError[activeWorkspace.value.id], labels[status])
})
const workspaceSyncError = computed(() => workspaceStore.syncError
  ? describeFailure(workspaceStore.syncError, t('dialogs.workspace.saveFailed'))
  : '')
const wallpaperMode = ref(true)
const currentWallpaper = ref(yuizakiConfig.slides[0] || '')
const activeVisionSettings = computed(() => workspaceStore.activeWorkspace.context.vision ?? {
  enabled: false,
  displayIndex: 0,
  captureMode: 'display' as const,
  region: { x: 0, y: 0, width: 1280, height: 720 },
  privacyMasks: [],
})
const chatState = computed(() => chatStore.state)
const showShortcuts = ref(false)
const showNotifPanel = ref(false)
const notifications = computed(() => chatStore.notifications || [])
const companionOptions = computed(() => {
  const companions = Array.isArray(companionStore.companions) ? companionStore.companions : []
  return companions
    .filter((item) => item && item.id && item.name)
    .map((item) => ({ id: item.id, name: item.name }))
})
const isElectronPanel = uiCapabilities.isElectron
const windowControlsCapability = computed(() => uiCapabilities.capability('electronIpc', 'windowControls', Boolean(petApi?.window)))
const browserWallpaperStyle = computed(() => ({
  '--browser-wallpaper': currentWallpaper.value ? `url("${currentWallpaper.value}")` : 'none',
}))
let browserPetVisibilityRequest = 0
let browserPetVisibilityRetryTimer: ReturnType<typeof window.setTimeout> | null = null
const syncBrowserPetLayer = (tab: NavigationModuleId): void => {
  // The browser conversation owns its in-frame renderer; every other tab
  // hands visibility back to the Electron desktop pet layer. Browser mode can
  // start before the control server is ready, so retry the latest request a
  // few times without allowing an old route change to win later.
  const requestId = ++browserPetVisibilityRequest
  if (browserPetVisibilityRetryTimer !== null) {
    window.clearTimeout(browserPetVisibilityRetryTimer)
    browserPetVisibilityRetryTimer = null
  }
  const desiredVisible = tab !== 'chat' || document.visibilityState === 'hidden'
  const attempt = async (retry: number): Promise<void> => {
    if (requestId !== browserPetVisibilityRequest || isElectronPanel.value) return
    try {
      await petControl.setVisible(desiredVisible)
    } catch (cause) {
      if (retry >= 3) {
        console.warn('[AppShell] failed to sync browser pet visibility', cause)
        return
      }
      browserPetVisibilityRetryTimer = window.setTimeout(() => {
        browserPetVisibilityRetryTimer = null
        void attempt(retry + 1)
      }, 500 * 2 ** retry)
    }
  }
  void attempt(0)
}
const handleCompanionChange = orchestrator.handleCompanionChange
let themeMediaQuery: MediaQueryList | null = null
let visualContextEnabled = activeVisionSettings.value.enabled
const visualCaptureRuntime = createVisualCaptureRuntime({
  getSettings: () => activeVisionSettings.value,
  getHealth: () => ({
    controlRunning: systemStore.controlRunning,
    pythonRunning: systemStore.pythonRunning,
  }),
  isDocumentHidden: () => document.hidden,
  getScreenApi: () => petApi?.screen,
  getSocket: getSocketClient,
  state: {
    markVisualPerceptionCapturing: systemStore.markVisualPerceptionCapturing,
    markVisualPerceptionReady: systemStore.markVisualPerceptionReady,
    markVisualPerceptionError: systemStore.markVisualPerceptionError,
  },
  logger,
})
const resolveTheme = (): 'light' | 'dark' => {
  const preferred = settingsStore.state.system.theme || 'light'
  if (preferred !== 'system') return preferred === 'dark' ? 'dark' : 'light'
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

const applyTheme = () => {
  const theme = resolveTheme()
  document.documentElement.setAttribute('data-theme', theme)
  document.documentElement.style.colorScheme = theme
}

const shortcuts = computed(() => [
  { key: '?', desc: t('shell.shortcuts.toggle') },
  { key: inputBindingsStore.state.settings.keyboard.interact || t('common.disabled'), desc: t('shell.shortcuts.dragMode') },
  { key: inputBindingsStore.state.settings.keyboard.lock || t('common.disabled'), desc: t('shell.shortcuts.lockMode') },
  { key: inputBindingsStore.state.settings.keyboard.openPanel || t('common.disabled'), desc: t('shell.shortcuts.openPanel') },
  { key: inputBindingsStore.state.settings.keyboard.toggleVision || t('common.disabled'), desc: t('shell.shortcuts.toggleVision') },
  { key: inputBindingsStore.pushToTalkLabel.value, desc: t('shell.shortcuts.voice') },
])

const activeModuleTitle = computed(() => {
  const module = enabledNavigationModules().find((item) => item.id === activeTab.value)
  return module?.title || yuizakiConfig.heroTitle
})
const companionStateLabel = computed(() => t(`companion.home.state.${companionRuntime.presentationState.value}`))

const handleGlobalKeydown = (event: KeyboardEvent) => {
  if (inputBindingsStore.state.browserFallback && handleBrowserShortcut(event)) return
  if (event.key === '?' && !event.ctrlKey && !event.metaKey && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
    showShortcuts.value = !showShortcuts.value
  }
  if (event.key === 'Escape') showShortcuts.value = false
}

const isEditableInputTarget = (target: EventTarget | null): boolean => {
  const element = target instanceof HTMLElement ? target : null
  return Boolean(element?.matches('input, textarea, select, [contenteditable="true"]'))
}

const dispatchBrowserInputAction = (action: KeyboardShortcutAction | 'startVoice' | 'stopVoice' | 'openPanel', force = false) => {
  if (!force && !inputBindingsStore.state.browserShortcutsEnabled) return
  if (!force) inputBindingsStore.markBrowserAction(action)
  window.dispatchEvent(new CustomEvent('yuizaki:input-action', { detail: { action } }))
}

const handleBrowserShortcut = (event: KeyboardEvent): boolean => {
  if (!inputBindingsStore.state.browserShortcutsEnabled) return false
  if (isEditableInputTarget(event.target)) return false
  const bindings = inputBindingsStore.state.settings.keyboard
  const action = (Object.keys(bindings) as KeyboardShortcutAction[]).find((candidate) => (
    acceleratorMatchesKeyboardEvent(event, bindings[candidate])
  ))
  if (!action) return false
  event.preventDefault()
  event.stopPropagation()
  if (event.repeat) return true
  if (action === 'toggleVision') {
    handleToggleVisionShortcut()
  } else if (action === 'emergencyStop') {
    chatStore.interrupt()
    dispatchBrowserInputAction(action)
  } else if (action === 'openPanel') {
    handlePanelOpenTab('chat')
    dispatchBrowserInputAction(action)
  } else {
    dispatchBrowserInputAction(action)
  }
  return true
}

const browserMouseButton = computed(() => inputBindingsStore.state.settings.pushToTalk.mouseButton - 1)
let heldBrowserMouseButton: number | null = null
const handleBrowserMouseDown = (event: MouseEvent) => {
  if (!inputBindingsStore.state.browserFallback || !inputBindingsStore.state.browserShortcutsEnabled || !inputBindingsStore.state.settings.pushToTalk.enabled) return
  if (event.button !== browserMouseButton.value || heldBrowserMouseButton !== null) return
  event.preventDefault()
  heldBrowserMouseButton = event.button
  dispatchBrowserInputAction('startVoice')
}
const handleBrowserMouseUp = (event: MouseEvent) => {
  if (event.button === heldBrowserMouseButton) releaseBrowserMouseVoice()
}
const releaseBrowserMouseVoice = () => {
  if (heldBrowserMouseButton === null) return
  heldBrowserMouseButton = null
  dispatchBrowserInputAction('stopVoice', true)
}

watch(() => inputBindingsStore.state.browserShortcutsEnabled, (enabled) => {
  if (!enabled) releaseBrowserMouseVoice()
})
watch(() => inputBindingsStore.state.settings.pushToTalk.enabled, (enabled) => {
  if (!enabled) releaseBrowserMouseVoice()
})

const handlePanelOpenTab = (tab: string) => {
  const normalizedTab = String(tab || '').trim().toLowerCase()
  if (!isPanelKey(normalizedTab)) return
  const workspaceId = encodeURIComponent(activeWorkspace.value.id || 'default')
  const sessionId = route.params.sessionId ? encodeURIComponent(String(route.params.sessionId)) : ''
  const suffix = normalizedTab === 'chat' && sessionId ? `/${sessionId}` : ''
  void router.push(`/w/${workspaceId}/${normalizedTab}${suffix}`)
}

const handleToggleVisionShortcut = () => {
  const vision = activeVisionSettings.value
  const enabled = !vision.enabled
  workspaceStore.updateWorkspaceContext(activeWorkspace.value.id, {
    vision: { ...vision, enabled },
  })
  ElMessage({
    message: enabled ? t('misc.petVisionResumed') : t('misc.petVisionPaused'),
    type: enabled ? 'success' : 'warning',
    duration: 1800,
  })
}

const callWindowAction = (action: 'minimize' | 'maximize' | 'close') => {
  const winApi = petApi?.window
  const capability = uiCapabilities.capability('electronIpc', 'windowControls', typeof winApi?.[action] === 'function')
  if (!capability.available) {
    ElMessage.info(capability.reason)
    return
  }
  winApi?.[action]?.()
}

const minimize = () => {
  if (isElectronPanel.value && activeTab.value === 'chat') {
    void petControl.setVisible(true).catch((cause) => {
      console.warn('[AppShell] failed to restore desktop pet before minimize', cause)
    })
  }
  callWindowAction('minimize')
}
const maximize = () => callWindowAction('maximize')
const close = () => callWindowAction('close')
const handleDocumentVisibilityChange = (): void => {
  if (document.hidden) releaseBrowserMouseVoice()
  syncBrowserPetLayer(activeTab.value)
}
const handlePermissionRequest = (data: unknown) => {
  if (!isPermissionRequestPayload(data)) return
  void publishCompanionRuntimeEvent({ source: 'permission', permission: 'waiting', requestId: data.request_id })
  dialogStore.openPermissionRequest(data)
}

const handleSocketDisconnect = () => {
  const requestId = dialogStore.permissionRequest?.request_id
  dialogStore.clearPermissionRequests()
  void publishCompanionRuntimeEvent({
    source: 'permission',
    permission: 'none',
    ...(requestId ? { requestId } : {}),
  })
}

const stopAppRuntime = () => {
  releaseBrowserMouseVoice()
  visualCaptureRuntime.stop()
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('mousedown', handleBrowserMouseDown, true)
  window.removeEventListener('mouseup', handleBrowserMouseUp, true)
  window.removeEventListener('blur', releaseBrowserMouseVoice)
  petApi?.off?.('panel:open-tab', handlePanelOpenTab)
  petApi?.off?.('shortcut:toggle-vision', handleToggleVisionShortcut)
  themeMediaQuery?.removeEventListener('change', applyTheme)
  systemStore.stopHealthCheck()
  companionRuntime.stopCompanionRuntime()
  const socketClient = getSocketClient()
  socketClient.off(SocketEvents.PERMISSION_REQUEST, handlePermissionRequest)
  socketClient.off(SocketEvents.DISCONNECT, handleSocketDisconnect)
  socketClient.off(SocketEvents.SCREENSHOT_RESULT, visualCaptureRuntime.handleResult)
  socketClient.off(SocketEvents.SCREENSHOT_CAPTURE_REQUEST, visualCaptureRuntime.handleCaptureRequest)
}

const appRuntimeTeardown = createAppRuntimeTeardown({
  stop: stopAppRuntime,
  disconnect: () => getSocketClient().disconnect(),
})
const teardownAppRuntime = () => appRuntimeTeardown.run()
defineExpose({ teardownAppRuntime })

watch(() => chatState.value.isGenerating, (generating) => {
  document.title = generating ? t('shell.status.thinking') : yuizakiConfig.heroTitle
})

onMounted(() => {
  void uiCapabilities.refresh()
  applyTheme()
  themeMediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null
  themeMediaQuery?.addEventListener('change', applyTheme)
  syncLocaleFromSettings()
  void settingsStore.fetchSettings().then(() => {
    applyTheme()
    syncLocaleFromSettings(settingsStore.state.error ? undefined : settingsStore.state.system.language)
  })
  void inputBindingsStore.load()
  wallpaperMode.value = activeWorkspace.value.context?.wallpaperMode ?? true
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('mousedown', handleBrowserMouseDown, true)
  window.addEventListener('mouseup', handleBrowserMouseUp, true)
  window.addEventListener('blur', releaseBrowserMouseVoice)
  document.addEventListener('visibilitychange', handleDocumentVisibilityChange)
  petApi?.on?.('panel:open-tab', handlePanelOpenTab)
  petApi?.on?.('shortcut:toggle-vision', handleToggleVisionShortcut)

  const socketClient = getSocketClient()
  socketClient.connect()
  systemStore.startHealthCheck(
    () => false,
    () => socketClient.isConnected(),
  )
  socketClient.on(SocketEvents.PERMISSION_REQUEST, handlePermissionRequest)
  socketClient.on(SocketEvents.DISCONNECT, handleSocketDisconnect)
  socketClient.on(SocketEvents.SCREENSHOT_RESULT, visualCaptureRuntime.handleResult)
  socketClient.on(SocketEvents.SCREENSHOT_CAPTURE_REQUEST, visualCaptureRuntime.handleCaptureRequest)
  systemStore.setVisualPerceptionEnabled(activeVisionSettings.value.enabled)

  companionRuntime.startCompanionRuntime(() => systemStore.controlRunning && systemStore.pythonRunning)
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', handleDocumentVisibilityChange)
  browserPetVisibilityRequest += 1
  if (browserPetVisibilityRetryTimer !== null) {
    window.clearTimeout(browserPetVisibilityRetryTimer)
    browserPetVisibilityRetryTimer = null
  }
  void teardownAppRuntime()
})

watch(() => settingsStore.state.system.theme, applyTheme)
watch(() => settingsStore.state.system.language, (language) => syncLocaleFromSettings(language))
watch([isElectronPanel, activeTab], ([electronPanel, tab]) => {
  if (!electronPanel) syncBrowserPetLayer(tab)
}, { immediate: true })
watch([activeTab, orchestrator.workspaceRouteReady], ([tab, ready]) => {
  if (!ready) return
  const context = activeWorkspace.value.context
  const recentTabs = [tab, ...(context.recentTabs ?? []).filter((item) => item !== tab)].slice(0, 8)
  workspaceStore.updateWorkspaceContext(activeWorkspace.value.id, { activeTab: tab, recentTabs })
})
watch(activeVisionSettings, () => {
  const wasEnabled = visualContextEnabled
  visualContextEnabled = activeVisionSettings.value.enabled
  if (wasEnabled !== visualContextEnabled) {
    console.info(`[Activity] Vision ${visualContextEnabled ? 'enabled' : 'disabled'}`)
  }
  visualCaptureRuntime.invalidate()
  systemStore.setVisualPerceptionEnabled(visualContextEnabled)
  if (wasEnabled && !visualContextEnabled) getSocketClient().clearVisualContext()
}, { deep: true })
watch(
  () => [systemStore.statusChecked, systemStore.controlRunning, systemStore.pythonRunning] as const,
  ([checked, controlRunning, pythonRunning]) => {
    const availability = !checked ? 'degraded' : controlRunning && pythonRunning ? 'online' : 'offline'
    void publishCompanionRuntimeEvent({ source: 'health', availability })
  },
  { immediate: true },
)
</script>

<style scoped>
.yuizaki-bg {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--yui-app-bg);
  color: var(--yui-text);
}

.shell-content {
  flex: 1;
  min-width: 0;
  height: 100%;
}

.shell {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  padding: 0;
  box-sizing: border-box;
  gap: 0;
}

.main {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  background: var(--yui-main-bg);
  padding: 12px 14px 14px;
  box-sizing: border-box;
}

.wallpaper-layer,
.wallpaper-blur,
.wallpaper-mask {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.wallpaper-layer {
  z-index: 0;
  background-position: center;
  background-size: cover;
  filter: saturate(1.22) contrast(1.08);
  opacity: 1;
  transition: opacity 0.3s ease;
}

.wallpaper-blur {
  display: none;
  z-index: 0;
  background-position: center;
  background-size: cover;
  filter: blur(24px) saturate(1.18);
  opacity: 0;
}

.wallpaper-mask {
  z-index: 1;
  background: var(--yui-panel-wallpaper-mask);
}

.wallpaper-on .wallpaper-layer {
  opacity: var(--yui-panel-wallpaper-opacity);
}

.content-frame {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
}

.app-main {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  contain: layout paint;
  isolation: isolate;
  border: 1px solid var(--yui-panel-border);
  border-radius: 8px;
  background: var(--yui-app-main-panel-bg);
  box-shadow: none;
}

.app-main.panel-mode {
  padding: 12px 14px 14px;
  border-color: var(--yui-panel-outline);
  background: var(--yui-panel-surface);
  background-clip: padding-box;
  box-shadow: var(--yui-panel-shadow);
}

.app-main.chat-mode {
  padding: 0;
  border-color: transparent;
  background: var(--yui-chat-page-bg);
  box-shadow: none;
}

.main--chat .wallpaper-layer {
  opacity: var(--yui-chat-wallpaper-opacity);
  filter: saturate(0.92) contrast(0.98);
}

.main--chat .wallpaper-mask {
  background: var(--yui-chat-wallpaper-mask);
}

.main--chat .wallpaper-blur {
  display: none;
}

.navigation-progress {
  position: fixed;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10000;
  padding: 6px 18px;
  border-radius: 0 0 8px 8px;
  background: var(--yui-chat-surface, #fff);
  color: var(--yui-text);
  box-shadow: var(--yui-panel-shadow);
  pointer-events: none;
}

.navigation-progress[role='alert'] {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.view-host {
  position: relative;
  flex: 1;
  min-height: 0;
  contain: layout paint;
}

.view-component {
  position: absolute;
  inset: 0;
}

.shortcuts-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(31, 34, 65, 0.28);
}

.shortcuts-modal {
  min-width: 320px;
  padding: 24px 28px;
  border-radius: var(--yui-radius-panel);
  border: 1px solid var(--yui-border);
  background: var(--yui-surface-raised);
  box-shadow: 0 26px 80px rgba(42, 45, 86, 0.24);
}

.shortcuts-modal h3 {
  margin: 0 0 16px;
  font-size: 17px;
}

.shortcut-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 0;
  border-bottom: 1px solid #f1f5f9;
  font-size: 14px;
}

.shortcut-item kbd {
  border: 1px solid #e2e8f0;
  border-radius: 5px;
  color: #334155;
  background: #f1f5f9;
  padding: 3px 8px;
  font-family: monospace;
  font-size: 13px;
}

.empty-notice,
.notice-time {
  color: #94a3b8;
  font-size: 13px;
}

.empty-notice {
  padding: 16px 0;
}

.animate-fade-in {
  animation: fadeIn 0.3s ease-out;
}

@keyframes pulse-dot {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(1.3); }
}

@keyframes blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0; }
}

@keyframes fadeIn {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
}

@media (max-width: 980px) {
  .shell {
    padding: 0;
  }

  .main {
    min-width: 0;
    padding: 10px 12px 12px;
  }

  .app-main.panel-mode {
    padding: 12px;
  }

  .wallpaper-layer,
  .wallpaper-blur {
    left: 0;
    right: 0;
    width: auto;
    transform: none;
  }
}

@media (max-width: 760px) {
  .shell {
    padding: 0;
  }

  .main {
    padding: 8px;
  }

  .app-main.panel-mode {
    padding: 8px;
  }

}
.workspace-save-status { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 4px 16px; font-size: 12px; color: var(--yui-muted); }
.workspace-save-status button { color: var(--yui-text); background: var(--yui-surface-raised); border: 1px solid var(--yui-border); border-radius: 6px; cursor: pointer; }
</style>

<style>
:root,
:root[data-theme='light'] {
  --yui-app-bg: radial-gradient(circle at 18% 12%, rgba(255, 214, 236, 0.68), transparent 28%),
    radial-gradient(circle at 82% 8%, rgba(177, 232, 255, 0.68), transparent 30%),
    linear-gradient(135deg, #fff7fb 0%, #eef8ff 48%, #fff5e8 100%);
  --yui-main-bg: linear-gradient(135deg, rgba(255, 247, 251, 0.2), rgba(236, 248, 255, 0.16));
  --yui-panel-bg: rgba(255, 255, 255, 0.035);
  --yui-panel-border: rgba(255, 255, 255, 0.54);
  --yui-panel-shine: rgba(255, 255, 255, 0.16);
  --yui-surface: rgba(255, 255, 255, 0.94);
  --yui-surface-raised: #ffffff;
  --yui-surface-muted: rgba(246, 248, 251, 0.62);
  --yui-surface-subtle: rgba(238, 244, 251, 0.56);
  --yui-panel-surface: rgba(255, 255, 255, 0.58);
  --yui-panel-surface-strong: rgba(255, 255, 255, 0.88);
  --yui-panel-outline: rgba(255, 255, 255, 0.78);
  --yui-panel-outline-strong: rgba(255, 255, 255, 0.94);
  --yui-panel-shadow: 0 12px 28px rgba(15, 23, 42, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.5);
  --yui-border: rgba(203, 213, 225, 0.9);
  --yui-border-strong: rgba(148, 163, 184, 0.72);
  --yui-shadow-card: 0 10px 24px rgba(15, 23, 42, 0.055);
  --yui-shadow-hover: 0 16px 32px rgba(15, 23, 42, 0.09);
  --yui-radius-card: 12px;
  --yui-radius-panel: 18px;
  --yui-accent: #2563eb;
  --yui-accent-soft: #eff6ff;
  --yui-success-soft: #ecfdf5;
  --yui-warning-soft: #fffbeb;
  --yui-danger-soft: #fff1f2;
  --yui-app-main-panel-bg: transparent;
  --yui-panel-wallpaper-opacity: 0.92;
  --yui-panel-wallpaper-mask: rgba(255, 255, 255, 0.08);
  --yui-chat-page-bg: transparent;
  --yui-chat-wallpaper-opacity: 1;
  --yui-chat-wallpaper-mask: transparent;
  --yui-chat-surface: rgba(255, 255, 255, 0.86);
  --yui-chat-surface-muted: rgba(241, 245, 249, 0.8);
  --yui-chat-sidebar-bg: rgba(244, 247, 251, 0.76);
  --yui-chat-border: rgba(203, 213, 225, 0.82);
  --yui-chat-text: #172033;
  --yui-chat-muted: #64748b;
  --yui-chat-hover: #e9eff6;
  --yui-chat-user-bg: #e8eef5;
  --yui-chat-assistant-bg: #ffffff;
  --yui-chat-focus: rgba(37, 99, 235, 0.3);
  --yui-text: #172033;
  --yui-muted: #64748b;
}

:root[data-theme='dark'] {
  --yui-app-bg: radial-gradient(circle at 18% 12%, rgba(47, 60, 103, 0.42), transparent 28%),
    radial-gradient(circle at 82% 8%, rgba(21, 94, 117, 0.36), transparent 30%),
    linear-gradient(135deg, #0b1020 0%, #111827 52%, #151827 100%);
  --yui-main-bg: linear-gradient(135deg, rgba(15, 23, 42, 0.5), rgba(17, 24, 39, 0.38));
  --yui-panel-bg: rgba(15, 23, 42, 0.24);
  --yui-panel-border: rgba(51, 65, 85, 0.72);
  --yui-panel-shine: rgba(255, 255, 255, 0.055);
  --yui-surface: rgba(15, 23, 42, 0.96);
  --yui-surface-raised: #111827;
  --yui-surface-muted: rgba(30, 41, 59, 0.64);
  --yui-surface-subtle: rgba(36, 48, 68, 0.58);
  --yui-panel-surface: rgba(15, 23, 42, 0.78);
  --yui-panel-surface-strong: rgba(15, 23, 42, 0.9);
  --yui-panel-outline: rgba(148, 163, 184, 0.46);
  --yui-panel-outline-strong: rgba(203, 213, 225, 0.66);
  --yui-panel-shadow: 0 14px 32px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.06);
  --yui-border: rgba(71, 85, 105, 0.82);
  --yui-border-strong: rgba(100, 116, 139, 0.82);
  --yui-shadow-card: 0 12px 28px rgba(0, 0, 0, 0.22);
  --yui-shadow-hover: 0 18px 40px rgba(0, 0, 0, 0.28);
  --yui-radius-card: 12px;
  --yui-radius-panel: 18px;
  --yui-accent: #60a5fa;
  --yui-accent-soft: rgba(37, 99, 235, 0.16);
  --yui-success-soft: rgba(16, 185, 129, 0.14);
  --yui-warning-soft: rgba(245, 158, 11, 0.14);
  --yui-danger-soft: rgba(244, 63, 94, 0.14);
  --yui-app-main-panel-bg: transparent;
  --yui-panel-wallpaper-opacity: 0.88;
  --yui-panel-wallpaper-mask: rgba(11, 18, 32, 0.16);
  --yui-chat-page-bg: transparent;
  --yui-chat-wallpaper-opacity: 1;
  --yui-chat-wallpaper-mask: transparent;
  --yui-chat-surface: rgba(17, 24, 39, 0.86);
  --yui-chat-surface-muted: rgba(30, 41, 59, 0.8);
  --yui-chat-sidebar-bg: rgba(11, 18, 32, 0.78);
  --yui-chat-border: rgba(71, 85, 105, 0.82);
  --yui-chat-text: #e5e7eb;
  --yui-chat-muted: #94a3b8;
  --yui-chat-hover: #243044;
  --yui-chat-user-bg: #263449;
  --yui-chat-assistant-bg: #111827;
  --yui-chat-focus: rgba(96, 165, 250, 0.42);
  --yui-text: #e5e7eb;
  --yui-muted: #94a3b8;
}

.yuizaki-bg.browser-mode {
  --yui-browser-bg: #edf2f7;
  --yui-browser-surface: rgba(255, 255, 255, 0.26);
  --yui-browser-border: rgba(255, 255, 255, 0.68);
  --yui-browser-text: #1f2937;
  --yui-success-text: #16713a;
  --yui-warning-text: #8a5a00;
  --yui-panel-wallpaper-opacity: 0.86;
  --yui-panel-wallpaper-mask: rgba(255, 255, 255, 0.06);
  --yui-panel-surface: rgba(255, 255, 255, 0.12);
  --yui-panel-surface-strong: rgba(255, 255, 255, 0.28);
  --yui-browser-card-surface: rgba(255, 255, 255, 0.74);
  --yui-browser-card-border: rgba(15, 23, 42, 0.14);
  --yui-browser-card-shadow: 0 12px 28px rgba(15, 23, 42, 0.13), inset 0 1px 0 rgba(255, 255, 255, 0.66);
  --yui-browser-composer-surface: rgba(255, 255, 255, 0.88);
  --yui-browser-composer-shadow: 0 10px 24px rgba(15, 23, 42, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.56);
  --yui-chat-surface: rgba(255, 255, 255, 0.78);
  --yui-chat-surface-muted: rgba(255, 255, 255, 0.68);
  --yui-chat-sidebar-bg: rgba(255, 255, 255, 0.7);
  --yui-chat-user-bg: rgba(255, 255, 255, 0.64);
  --yui-chat-assistant-bg: rgba(255, 255, 255, 0.7);
  --yui-chat-wallpaper-opacity: 1;
  --yui-chat-wallpaper-mask: transparent;
  background-color: var(--yui-browser-bg);
  background-image: var(--browser-wallpaper);
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
}

:root[data-theme='dark'] .yuizaki-bg.browser-mode {
  --yui-browser-bg: #111827;
  --yui-browser-surface: rgba(24, 34, 53, 0.52);
  --yui-browser-border: #334155;
  --yui-browser-text: #e5e7eb;
  --yui-success-text: #6ee7a0;
  --yui-warning-text: #f5c76b;
  --yui-panel-wallpaper-opacity: 0.82;
  --yui-panel-wallpaper-mask: rgba(11, 18, 32, 0.22);
  --yui-panel-surface: rgba(15, 23, 42, 0.36);
  --yui-panel-surface-strong: rgba(15, 23, 42, 0.5);
  --yui-browser-card-surface: rgba(15, 23, 42, 0.82);
  --yui-browser-card-border: rgba(203, 213, 225, 0.32);
  --yui-browser-card-shadow: 0 12px 28px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  --yui-browser-composer-surface: rgba(15, 23, 42, 0.8);
  --yui-browser-composer-shadow: 0 12px 28px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  --yui-chat-surface: rgba(17, 24, 39, 0.82);
  --yui-chat-surface-muted: rgba(30, 41, 59, 0.72);
  --yui-chat-sidebar-bg: rgba(11, 18, 32, 0.74);
  --yui-chat-user-bg: rgba(38, 52, 73, 0.7);
  --yui-chat-assistant-bg: rgba(17, 24, 39, 0.74);
  --yui-chat-wallpaper-opacity: 1;
  --yui-chat-wallpaper-mask: rgba(11, 18, 32, 0.1);
}

.yuizaki-bg.browser-mode .sidebar,
.yuizaki-bg.browser-mode .topbar {
  border-color: var(--yui-browser-border);
  background: var(--yui-browser-surface);
  box-shadow: none;
  backdrop-filter: blur(4px) saturate(1.06);
}

@media (prefers-reduced-motion: reduce) {
  .yuizaki-bg *,
  .yuizaki-bg *::before,
  .yuizaki-bg *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    scroll-behavior: auto !important;
    transition-duration: 0.01ms !important;
  }
}

.yuizaki-bg.browser-mode .main {
  background: transparent;
}

.yuizaki-bg.browser-mode .wallpaper-layer,
.yuizaki-bg.browser-mode .wallpaper-blur,
.yuizaki-bg.browser-mode .wallpaper-mask {
  opacity: 0;
}

.yuizaki-bg.browser-mode .app-main.panel-mode {
  border: 0;
  border-color: var(--yui-browser-border);
  background: transparent;
  box-shadow: none;
}

.yuizaki-bg.browser-mode .app-main.panel-mode :is(.el-card, .el-tabs--border-card, .el-descriptions, .el-alert, .el-table, [class*='-card']) {
  border-color: var(--yui-browser-card-border);
  background: var(--yui-browser-card-surface);
  background-clip: padding-box;
  box-shadow: var(--yui-browser-card-shadow);
}

.yuizaki-bg .el-card,
.yuizaki-bg .el-tabs--border-card,
.yuizaki-bg .el-table,
.yuizaki-bg .el-descriptions,
.yuizaki-bg .el-alert {
  border: 1px solid var(--yui-panel-outline);
  border-color: var(--yui-panel-outline);
  border-radius: var(--yui-radius-card);
  background: var(--yui-panel-surface);
  background-clip: padding-box;
  box-shadow: var(--yui-panel-shadow);
  color: var(--yui-text);
}

.yuizaki-bg .el-card__header,
.yuizaki-bg .el-tabs--border-card > .el-tabs__header,
.yuizaki-bg .el-table th.el-table__cell {
  border-color: var(--yui-border);
  background: var(--yui-surface-muted);
}

.yuizaki-bg .el-tabs--border-card > .el-tabs__content,
.yuizaki-bg .el-table tr,
.yuizaki-bg .el-table__body,
.yuizaki-bg .el-table__inner-wrapper::before {
  background: transparent;
}

.yuizaki-bg .el-input__wrapper,
.yuizaki-bg .el-select__wrapper,
.yuizaki-bg .el-textarea__inner,
.yuizaki-bg .el-input-number,
.yuizaki-bg .el-radio-button__inner {
  border-color: var(--yui-border);
  background: var(--yui-surface-raised);
  box-shadow: 0 0 0 1px var(--yui-border) inset;
  font-family: var(--yui-font-sans);
}

.yuizaki-bg .el-button,
.yuizaki-bg .el-tag {
  font-family: var(--yui-font-sans);
}

.yuizaki-bg .el-button {
  min-height: 32px;
  border-radius: 9px;
  font-weight: 650;
}

.yuizaki-bg .el-button--small {
  min-height: 28px;
  border-radius: 8px;
}

.yuizaki-bg .el-button + .el-button {
  margin-left: 0;
}

.yuizaki-bg .el-tag {
  border-radius: 999px;
  font-weight: 650;
}

.yuizaki-bg .el-button:not(.is-text) {
  border-color: var(--yui-border);
  background: var(--yui-surface-raised);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.yuizaki-bg .el-button:not(.is-text):hover,
.yuizaki-bg .el-button:not(.is-text):focus-visible {
  border-color: var(--yui-border-strong);
  color: var(--yui-accent);
  background: var(--yui-accent-soft);
}

.yuizaki-bg .el-button--primary:not(.is-text),
.yuizaki-bg .el-radio-button__original-radio:checked + .el-radio-button__inner {
  border-color: var(--yui-accent);
  color: #fff;
  background: var(--yui-accent);
  box-shadow: 0 8px 18px rgba(37, 99, 235, 0.18);
}

.yuizaki-bg .el-button--primary:not(.is-text):hover,
.yuizaki-bg .el-button--primary:not(.is-text):focus-visible {
  border-color: var(--yui-accent);
  color: #fff;
  background: var(--yui-accent);
  filter: brightness(1.03);
}

.yuizaki-bg.yuizaki-bg .el-card,
.yuizaki-bg.yuizaki-bg .el-tabs--border-card,
.yuizaki-bg.yuizaki-bg .el-descriptions,
.yuizaki-bg.yuizaki-bg .el-alert,
.yuizaki-bg.yuizaki-bg .el-table,
.yuizaki-bg.yuizaki-bg .el-drawer,
.yuizaki-bg.yuizaki-bg .panel-card,
.yuizaki-bg.yuizaki-bg .metric-card,
.yuizaki-bg.yuizaki-bg .ops-card,
.yuizaki-bg.yuizaki-bg .ops-status-card,
.yuizaki-bg.yuizaki-bg .control-card,
.yuizaki-bg.yuizaki-bg .status-card,
.yuizaki-bg.yuizaki-bg .mode-card,
.yuizaki-bg.yuizaki-bg .server-card,
.yuizaki-bg.yuizaki-bg .host-card,
.yuizaki-bg.yuizaki-bg .plugin-card,
.yuizaki-bg.yuizaki-bg .preset-card,
.yuizaki-bg.yuizaki-bg .launch-card,
.yuizaki-bg.yuizaki-bg .schedule-card,
.yuizaki-bg.yuizaki-bg .schedule-item,
.yuizaki-bg.yuizaki-bg .run-card,
.yuizaki-bg.yuizaki-bg .loop-log-card,
.yuizaki-bg.yuizaki-bg .observability-card,
.yuizaki-bg.yuizaki-bg .voice-card,
.yuizaki-bg.yuizaki-bg .service-item,
.yuizaki-bg.yuizaki-bg .runway-step,
.yuizaki-bg.yuizaki-bg .command-item,
.yuizaki-bg.yuizaki-bg .permission-item,
.yuizaki-bg.yuizaki-bg .audit-item,
.yuizaki-bg.yuizaki-bg .detail-block,
.yuizaki-bg.yuizaki-bg .contribution-item,
.yuizaki-bg.yuizaki-bg .object-item,
.yuizaki-bg.yuizaki-bg .summary-detail-card,
.yuizaki-bg.yuizaki-bg .session-card,
.yuizaki-bg.yuizaki-bg .context-menu,
.yuizaki-bg.yuizaki-bg .toolbar,
.yuizaki-bg.yuizaki-bg .plugin-toolbar,
.yuizaki-bg.yuizaki-bg .governance-toolbar,
.yuizaki-bg.yuizaki-bg .voice-toolbar,
  .yuizaki-bg.yuizaki-bg .panel-toolbar {
  border-color: var(--yui-panel-outline);
  border-radius: var(--yui-radius-card);
  background: var(--yui-panel-surface);
  background-clip: padding-box;
  box-shadow: var(--yui-panel-shadow);
}

.yuizaki-bg.yuizaki-bg .panel-mode .el-card,
.yuizaki-bg.yuizaki-bg .panel-mode .el-tabs--border-card,
.yuizaki-bg.yuizaki-bg .panel-mode .el-descriptions,
.yuizaki-bg.yuizaki-bg .panel-mode .el-alert,
.yuizaki-bg.yuizaki-bg .panel-mode .el-table,
.yuizaki-bg.yuizaki-bg .panel-mode .panel-card,
.yuizaki-bg.yuizaki-bg .panel-mode .metric-card,
.yuizaki-bg.yuizaki-bg .panel-mode .ops-card,
.yuizaki-bg.yuizaki-bg .panel-mode .ops-status-card,
.yuizaki-bg.yuizaki-bg .panel-mode .control-card,
.yuizaki-bg.yuizaki-bg .panel-mode .status-card,
.yuizaki-bg.yuizaki-bg .panel-mode .mode-card,
.yuizaki-bg.yuizaki-bg .panel-mode .server-card,
.yuizaki-bg.yuizaki-bg .panel-mode .host-card,
.yuizaki-bg.yuizaki-bg .panel-mode .plugin-card,
.yuizaki-bg.yuizaki-bg .panel-mode .preset-card,
.yuizaki-bg.yuizaki-bg .panel-mode .launch-card,
.yuizaki-bg.yuizaki-bg .panel-mode .schedule-card,
.yuizaki-bg.yuizaki-bg .panel-mode .schedule-item,
.yuizaki-bg.yuizaki-bg .panel-mode .run-card,
.yuizaki-bg.yuizaki-bg .panel-mode .loop-log-card,
.yuizaki-bg.yuizaki-bg .panel-mode .observability-card,
.yuizaki-bg.yuizaki-bg .panel-mode .voice-card,
.yuizaki-bg.yuizaki-bg .panel-mode .service-item,
.yuizaki-bg.yuizaki-bg .panel-mode .runway-step,
.yuizaki-bg.yuizaki-bg .panel-mode .command-item,
.yuizaki-bg.yuizaki-bg .panel-mode .permission-item,
.yuizaki-bg.yuizaki-bg .panel-mode .audit-item,
.yuizaki-bg.yuizaki-bg .panel-mode .detail-block,
.yuizaki-bg.yuizaki-bg .panel-mode .contribution-item,
.yuizaki-bg.yuizaki-bg .panel-mode .object-item,
.yuizaki-bg.yuizaki-bg .panel-mode .summary-detail-card,
.yuizaki-bg.yuizaki-bg .panel-mode .session-card {
  box-shadow: none;
}

.yuizaki-bg.yuizaki-bg .metric-card.green,
.yuizaki-bg.yuizaki-bg .metric-card.blue,
.yuizaki-bg.yuizaki-bg .metric-card.violet,
.yuizaki-bg.yuizaki-bg .metric-card.amber,
.yuizaki-bg.yuizaki-bg .metric-card.red,
.yuizaki-bg.yuizaki-bg .metric-card.slate,
.yuizaki-bg.yuizaki-bg .host-card.green,
.yuizaki-bg.yuizaki-bg .host-card.blue,
.yuizaki-bg.yuizaki-bg .host-card.violet,
.yuizaki-bg.yuizaki-bg .ops-status-card.online,
.yuizaki-bg.yuizaki-bg .ops-status-card.warning,
.yuizaki-bg.yuizaki-bg .ops-status-card.offline,
.yuizaki-bg.yuizaki-bg .model-card,
.yuizaki-bg.yuizaki-bg .safety-card,
.yuizaki-bg.yuizaki-bg .appearance-card,
.yuizaki-bg.yuizaki-bg .recovery-card,
.yuizaki-bg.yuizaki-bg .pet-ops-card {
  background: var(--yui-surface-muted);
}

.yuizaki-bg.yuizaki-bg .metric-card.green,
.yuizaki-bg.yuizaki-bg .metric-card.tone-emerald,
.yuizaki-bg.yuizaki-bg .host-card.green,
.yuizaki-bg.yuizaki-bg .ops-status-card.online {
  background: var(--yui-success-soft);
}

.yuizaki-bg.yuizaki-bg .metric-card.amber,
.yuizaki-bg.yuizaki-bg .metric-card.tone-amber,
.yuizaki-bg.yuizaki-bg .ops-status-card.warning {
  background: var(--yui-warning-soft);
}

.yuizaki-bg.yuizaki-bg .metric-card.red,
.yuizaki-bg.yuizaki-bg .metric-card.tone-rose,
.yuizaki-bg.yuizaki-bg .ops-status-card.offline {
  background: var(--yui-danger-soft);
}

.yuizaki-bg.yuizaki-bg .metric-card.blue,
.yuizaki-bg.yuizaki-bg .metric-card.tone-blue,
.yuizaki-bg.yuizaki-bg .metric-card.violet,
.yuizaki-bg.yuizaki-bg .host-card.blue,
.yuizaki-bg.yuizaki-bg .host-card.violet {
  background: var(--yui-accent-soft);
}

.yuizaki-bg.yuizaki-bg .el-card__header,
.yuizaki-bg.yuizaki-bg .el-card__body,
.yuizaki-bg.yuizaki-bg .el-tabs--border-card > .el-tabs__header,
.yuizaki-bg.yuizaki-bg .el-tabs--border-card > .el-tabs__content,
.yuizaki-bg.yuizaki-bg .el-table th.el-table__cell,
.yuizaki-bg.yuizaki-bg .el-table tr,
.yuizaki-bg.yuizaki-bg .el-table td.el-table__cell,
.yuizaki-bg.yuizaki-bg .el-table__body,
.yuizaki-bg.yuizaki-bg .el-table__header,
.yuizaki-bg.yuizaki-bg .el-table__inner-wrapper,
.yuizaki-bg.yuizaki-bg .el-table__empty-block {
  background: transparent;
}

.yuizaki-bg.yuizaki-bg .el-input__wrapper,
.yuizaki-bg.yuizaki-bg .el-select__wrapper,
.yuizaki-bg.yuizaki-bg .el-textarea__inner,
.yuizaki-bg.yuizaki-bg .el-input-number,
.yuizaki-bg.yuizaki-bg .el-radio-button__inner,
.yuizaki-bg.yuizaki-bg .search-input,
.yuizaki-bg.yuizaki-bg .composer-box,
.yuizaki-bg.yuizaki-bg .message-bubble,
.yuizaki-bg.yuizaki-bg .md-content pre,
.yuizaki-bg.yuizaki-bg .md-content code {
  border-color: var(--yui-border);
  background: var(--yui-surface-raised);
  box-shadow: 0 0 0 1px var(--yui-border) inset;
}

.yuizaki-bg .el-input__wrapper,
.yuizaki-bg .el-select__wrapper,
.yuizaki-bg .el-input-number {
  border-radius: 10px;
}

.yuizaki-bg .el-textarea__inner {
  border-radius: 10px;
}

.yuizaki-bg .el-card__header {
  font-weight: 750;
}

.yuizaki-bg .panel-mode .el-alert__content,
.yuizaki-bg .panel-mode .el-alert__title,
.yuizaki-bg .panel-mode .el-alert__description {
  min-width: 0;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}

.yuizaki-bg .panel-mode .el-slider {
  max-width: 100%;
  min-width: 0;
}

.yuizaki-bg .panel-mode .el-card__body,
.yuizaki-bg .panel-mode .el-card__header,
.yuizaki-bg .panel-mode .toolbar-actions,
.yuizaki-bg .panel-mode .hero-actions,
.yuizaki-bg .panel-mode .card-head,
.yuizaki-bg .panel-mode .card-header,
.yuizaki-bg .panel-mode .section-header {
  min-width: 0;
}

.yuizaki-bg .panel-mode .toolbar-actions,
.yuizaki-bg .panel-mode .hero-actions {
  flex-wrap: wrap;
}

.yuizaki-bg .panel-mode .metric-card,
.yuizaki-bg .panel-mode .summary-card,
.yuizaki-bg .panel-mode .status-card,
.yuizaki-bg .panel-mode .panel-card {
  min-width: 0;
  box-sizing: border-box;
}

.yuizaki-bg .app-main.panel-mode > .view-host > .view-component > .panel-shell {
  background: transparent;
  box-shadow: none;
}

.yuizaki-bg .el-table,
.yuizaki-bg .el-descriptions {
  max-width: 100%;
  overflow-x: auto;
}

body .el-dialog,
body .el-message-box,
body .el-drawer,
body .el-popper,
body .el-select__popper,
body .el-picker-panel,
body .el-dropdown__popper {
  border-color: var(--yui-border);
  border-radius: var(--yui-radius-panel);
  background: var(--yui-surface-raised);
  box-shadow: 0 24px 72px rgba(15, 23, 42, 0.18);
}

body .el-dialog__header,
body .el-dialog__body,
body .el-message-box__header,
body .el-message-box__content,
body .el-drawer__header,
body .el-drawer__body,
body .el-popper .el-select-dropdown,
body .el-popper .el-dropdown-menu {
  background: transparent;
}

[data-theme='dark'] .yuizaki-bg .el-card,
[data-theme='dark'] .yuizaki-bg .el-tabs--border-card,
[data-theme='dark'] .yuizaki-bg .el-table,
[data-theme='dark'] .yuizaki-bg .el-descriptions,
[data-theme='dark'] .yuizaki-bg .el-alert {
  border-color: rgba(51, 65, 85, 0.72);
  background: rgba(15, 23, 42, 0.36);
  color: #e5e7eb;
}

[data-theme='dark'] body .el-dialog,
[data-theme='dark'] body .el-message-box,
[data-theme='dark'] body .el-drawer,
[data-theme='dark'] body .el-popper,
[data-theme='dark'] body .el-select__popper,
[data-theme='dark'] body .el-picker-panel,
[data-theme='dark'] body .el-dropdown__popper {
  border-color: rgba(51, 65, 85, 0.72);
  background: rgba(15, 23, 42, 0.94);
  color: #e5e7eb;
}

[data-theme='dark'] body .el-select-dropdown__item,
[data-theme='dark'] body .el-dropdown-menu__item,
[data-theme='dark'] body .el-message-box__title,
[data-theme='dark'] body .el-dialog__title {
  color: #e5e7eb;
}

[data-theme='dark'] .yuizaki-bg .sidebar {
  border-color: rgba(148, 163, 184, 0.42);
  background:
    linear-gradient(155deg, rgba(30, 41, 59, 0.76), rgba(15, 23, 42, 0.88)),
    rgba(15, 23, 42, 0.92);
}

[data-theme='dark'] .yuizaki-bg .brand-name,
[data-theme='dark'] .yuizaki-bg .menu-item,
[data-theme='dark'] .yuizaki-bg .menu-item.admin {
  color: #dbeafe;
}

[data-theme='dark'] .yuizaki-bg .menu-section-label,
[data-theme='dark'] .yuizaki-bg .admin-label {
  color: #93a4bd;
}

[data-theme='dark'] .yuizaki-bg .menu-item:hover,
[data-theme='dark'] .yuizaki-bg .menu-item.active {
  border-color: rgba(226, 232, 240, 0.42);
  background: rgba(226, 232, 240, 0.1);
  color: #f8fafc;
}
</style>
