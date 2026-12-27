import { computed, watch, type Ref } from 'vue'
import type { useSettingsDomain } from './useSettingsDomain'

type SettingsRuntimeDomain = Pick<ReturnType<typeof useSettingsDomain>,
  | 'runtimeReload' | 'runtimeStatusRequest' | 'runtimeRetryRequest'
  | 'loadRuntimeStatus' | 'retryRuntime'
  | 'llmStatus' | 'llmStatusRequest' | 'loadLlmStatus'
  | 'ttsStatus' | 'ttsStatusRequest' | 'loadTtsStatus'
>

interface SettingsRuntimeStatusDependencies extends SettingsRuntimeDomain {
  lastApplied: Ref<string[]>
  lastRuntimePending: Ref<string[]>
  isActive: () => boolean
  isUnmounted: () => boolean
  isSectionVisible: (section: 'llm' | 'voice') => boolean
}

export const useSettingsRuntimeStatus = (deps: SettingsRuntimeStatusDependencies) => {
  const {
    runtimeReload, runtimeStatusRequest, runtimeRetryRequest, loadRuntimeStatus, retryRuntime,
    llmStatus, llmStatusRequest, loadLlmStatus, ttsStatus, ttsStatusRequest, loadTtsStatus,
    lastApplied, lastRuntimePending, isSectionVisible,
  } = deps

  const runtimeFailedSections = computed(() => Object.entries(runtimeReload.value?.sections || {})
    .filter(([, status]) => status.state === 'failed' || status.state === 'unavailable').map(([section]) => section))
  let runtimeStatusTimer: ReturnType<typeof setTimeout> | null = null

  const stopRuntimeStatusPoll = () => {
    if (runtimeStatusTimer !== null) clearTimeout(runtimeStatusTimer)
    runtimeStatusTimer = null
  }
  const observedServiceTargets = new Map<string, number>()
  const refreshedServiceTargets = new Map<string, number>()
  const syncRuntimeReloadDisplay = () => {
    for (const section of ['llm', 'tts']) {
      const status = runtimeReload.value?.sections[section]
      if (!status) continue
      if (observedServiceTargets.get(section) !== status.target_revision) {
        observedServiceTargets.set(section, status.target_revision)
        if (section === 'llm') { llmStatusRequest.reset(); llmStatus.value = null }
        else { ttsStatusRequest.reset(); ttsStatus.value = null }
      }
      if (isSectionVisible(section === 'llm' ? 'llm' : 'voice') && status.state === 'applied' && status.applied_revision === status.target_revision && refreshedServiceTargets.get(section) !== status.target_revision) {
        refreshedServiceTargets.set(section, status.target_revision)
        if (section === 'llm') void loadLlmStatus()
        else void loadTtsStatus()
      }
    }
    const entries = Object.entries(runtimeReload.value?.sections || {})
    lastApplied.value = entries.filter(([, status]) => status.state === 'applied' && status.applied_revision === status.target_revision).map(([section]) => section)
    lastRuntimePending.value = entries.filter(([, status]) => status.state === 'pending' || status.state === 'applying').map(([section]) => section)
  }
  const scheduleRuntimeStatusPoll = () => {
    stopRuntimeStatusPoll()
    if (!deps.isActive() || deps.isUnmounted() || document.hidden || !lastRuntimePending.value.length || runtimeStatusRequest.error) return
    runtimeStatusTimer = setTimeout(() => void refreshRuntimeApplication(), 1000)
  }
  const refreshRuntimeApplication = async () => {
    if (!deps.isActive() || deps.isUnmounted() || document.hidden || runtimeStatusRequest.loading || runtimeRetryRequest.loading) return
    await loadRuntimeStatus()
    if (deps.isUnmounted()) return
    syncRuntimeReloadDisplay()
    scheduleRuntimeStatusPoll()
  }

  const retryRuntimeApplication = async (targets: Record<string, number>) => {
    // Freeze target revisions in the feedback component; the backend rejects stale retries.
    const result = await retryRuntime({ ...targets })
    if (!result || deps.isUnmounted()) return
    syncRuntimeReloadDisplay()
    scheduleRuntimeStatusPoll()
  }

  watch(runtimeReload, () => {
    syncRuntimeReloadDisplay()
    scheduleRuntimeStatusPoll()
  })

  return {
    runtimeFailedSections,
    syncRuntimeReloadDisplay,
    stopRuntimeStatusPoll,
    scheduleRuntimeStatusPoll,
    refreshRuntimeApplication,
    retryRuntimeApplication,
  }
}
