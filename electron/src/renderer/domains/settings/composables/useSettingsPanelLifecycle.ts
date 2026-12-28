import { onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import { settingsSaveState as saveQueue } from '../settingsSaveState'
import { createSectionRefreshCoordinator } from './sectionRefreshCoordinator'
import type { useSettingsDomain } from './useSettingsDomain'
import type { useSettingsSave } from './useSettingsSave'

export const commonSettingSectionIds = ['system', 'llm', 'voice'] as const
export const advancedSettingSectionIds = ['access', 'asr', 'memory', 'summary', 'svc', 'resources', 'admin'] as const
const settingSectionIds = [...commonSettingSectionIds, ...advancedSettingSectionIds] as const
const isAdvancedSection = (section: SettingSectionId) => advancedSettingSectionIds.some((id) => id === section)
export type SettingSectionId = typeof settingSectionIds[number]

type SettingsPanelLifecycleDependencies = Pick<ReturnType<typeof useSettingsDomain>, 'settings' | 'settingsRequest' | 'loadSettings'>
  & Pick<ReturnType<typeof useSettingsSave>, 'captureFormDraft' | 'hydratePreservingDraft' | 'notifySaveIdle' | 'waitForSaveIdle' | 'saveInFlight'>
  & {
    route: RouteLocationNormalizedLoaded
    refreshSettingsSection: (section: SettingSectionId) => Promise<void>
    refreshRuntimeApplication: () => Promise<void>
    scheduleRuntimeStatusPoll: () => void
    stopRuntimeStatusPoll: () => void
    stopResourceProgressPolling: () => void
    stopLlmModelDiscoveryTimer: () => void
    invalidateLlmModelDiscovery: (options: { preserveLast: boolean }) => void
  }

export function useSettingsPanelLifecycle(deps: SettingsPanelLifecycleDependencies) {
  const {
    route, settings, settingsRequest, loadSettings, captureFormDraft, hydratePreservingDraft,
    saveInFlight, notifySaveIdle, waitForSaveIdle, refreshSettingsSection, refreshRuntimeApplication,
    scheduleRuntimeStatusPoll, stopRuntimeStatusPoll,
    stopResourceProgressPolling, stopLlmModelDiscoveryTimer, invalidateLlmModelDiscovery,
  } = deps

  const activeSection = ref<SettingSectionId>('system')
  const advancedSettingsOpen = ref(false)
  const selectSection = (section: SettingSectionId) => {
    if (isAdvancedSection(section)) advancedSettingsOpen.value = true
    activeSection.value = section
  }
  const toggleAdvancedSettings = () => {
    if (advancedSettingsOpen.value && isAdvancedSection(activeSection.value)) selectSection('system')
    advancedSettingsOpen.value = !advancedSettingsOpen.value
  }
  const syncSectionFromRoute = () => {
    if (route.name !== 'settings') return
    const requested = Array.isArray(route.query.section) ? route.query.section[0] : route.query.section
    const section = settingSectionIds.find((id) => id === requested) ?? 'system'
    advancedSettingsOpen.value = isAdvancedSection(section)
    activeSection.value = section
  }

  let unmounted = false
  let settingsActive = true
  let initialActivation = true
  const isSectionVisible = (section: SettingSectionId) => settingsActive && !unmounted && !document.hidden && activeSection.value === section

  const loadPanelSettings = async () => {
    const completionBefore = saveQueue.completion.value
    const loaded = await loadSettings()
    // A write from another panel may finish while this GET is still returning an older snapshot.
    const completion = saveQueue.completion.value
    if (completion && completion !== completionBefore) {
      settings.value = completion.normalizedSettings
      return completion.normalizedSettings
    }
    return loaded
  }
  const refreshActivatedSettings = async () => {
    if (!settingsActive || unmounted || document.hidden) return
    if (saveQueue.adminInFlight) await new Promise<void>((resolve) => saveQueue.adminResolvers.push(resolve))
    if (saveInFlight.value) await waitForSaveIdle()
    if (!settingsActive || unmounted || document.hidden) return
    const before = captureFormDraft()
    const loaded = await loadPanelSettings()
    if (!loaded || unmounted) return
    hydratePreservingDraft(before, loaded)
  }

  // Only the visible subpage starts auxiliary requests. The coordinator deduplicates
  // overlapping mount, route, and activation notifications per section.
  const refreshActiveSection = createSectionRefreshCoordinator<SettingSectionId>({
    getSection: () => activeSection.value,
    isReady: () => Boolean(settings.value) && !settingsRequest.loading,
    isVisible: isSectionVisible,
    refreshSection: refreshSettingsSection,
    onError: (error) => console.info('[Settings] Section refresh unavailable:', error),
  })

  const refreshVisibleSettings = () => {
    void refreshActivatedSettings().then(() => {
      void refreshRuntimeApplication()
      return refreshActiveSection()
    })
  }

  const handleResourceProgressVisibility = () => {
    if (document.hidden || !settingsActive) {
      stopRuntimeStatusPoll()
      stopResourceProgressPolling()
      invalidateLlmModelDiscovery({ preserveLast: true })
      return
    }
    refreshVisibleSettings()
    scheduleRuntimeStatusPoll()
  }

  onActivated(() => {
    settingsActive = true
    if (initialActivation) {
      initialActivation = false
      return
    }
    syncSectionFromRoute()
    refreshVisibleSettings()
  })
  onDeactivated(() => {
    settingsActive = false
    invalidateLlmModelDiscovery({ preserveLast: true })
    stopRuntimeStatusPoll()
    stopResourceProgressPolling()
  })

  onMounted(async () => {
    syncSectionFromRoute()
    const before = captureFormDraft()
    document.addEventListener('visibilitychange', handleResourceProgressVisibility)
    const loaded = await loadPanelSettings()
    if (!loaded || unmounted) return
    hydratePreservingDraft(before, loaded)
    void refreshRuntimeApplication()
    void refreshActiveSection()
  })

  onUnmounted(() => {
    unmounted = true
    stopRuntimeStatusPoll()
    stopLlmModelDiscoveryTimer()
    stopResourceProgressPolling()
    document.removeEventListener('visibilitychange', handleResourceProgressVisibility)
    notifySaveIdle()
  })

  watch(() => route.query.section, syncSectionFromRoute, { immediate: true })

  watch(activeSection, () => {
    invalidateLlmModelDiscovery({ preserveLast: true })
    stopResourceProgressPolling()
    void refreshActiveSection()
  })

  return {
    activeSection,
    advancedSettingsOpen,
    selectSection,
    toggleAdvancedSettings,
    isActive: () => settingsActive,
    isUnmounted: () => unmounted,
    isSectionVisible,
    refreshActivatedSettings,
    refreshActiveSection,
    handleResourceProgressVisibility,
  }
}
