import { computed, ref } from 'vue'
import type { PetApi } from '@/../shared/pet-api'
import type { OnboardingReadinessSnapshot } from '@/../shared/onboarding-readiness'
import { t } from '@/i18n'
import { getOnboardingApi } from './onboardingApi'

type Action = 'start' | 'scan' | 'repair' | 'cancel'

export function useReadinessCheck(api: NonNullable<PetApi['onboarding']> = getOnboardingApi()) {
  const snapshot = ref<OnboardingReadinessSnapshot | null>(null)
  const loading = ref(false)
  const loadError = ref('')
  const actionError = ref('')
  const action = ref<Action | null>(null)
  let watchGeneration = 0
  let actionGeneration = 0
  let watching = false
  let initialPolls = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const operation = computed(() => snapshot.value?.operation)
  const busy = computed(() => Boolean(action.value) || operation.value === 'backend_start' || operation.value === 'probe_scan')
  const starting = computed(() => operation.value === 'backend_start' || (action.value === 'start' && operation.value !== 'probe_scan'))
  const cancellable = computed(() => action.value !== 'cancel' && (starting.value || (operation.value === 'probe_scan' && Boolean(snapshot.value?.runId))))
  const accept = (next: OnboardingReadinessSnapshot) => {
    if (!snapshot.value || next.revision >= snapshot.value.revision) snapshot.value = next
  }
  const message = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : t(fallback)

  const schedulePoll = () => {
    if (!watching || timer !== undefined) return
    const waitingForInitial = initialPolls > 0 && !snapshot.value?.probes.length
    if (!busy.value && !waitingForInitial) return
    timer = setTimeout(() => {
      timer = undefined
      if (waitingForInitial && !busy.value) initialPolls -= 1
      void refresh(false)
    }, 900)
  }

  const refresh = async (showLoading = true) => {
    if (!watching) return
    const generation = watchGeneration
    if (showLoading) loading.value = true
    try {
      const next = await api.snapshot()
      if (generation !== watchGeneration) return
      accept(next)
      loadError.value = ''
    } catch (cause) {
      if (generation === watchGeneration) loadError.value = message(cause, 'onboarding.loadFailed')
    } finally {
      if (generation === watchGeneration) {
        loading.value = false
        schedulePoll()
      }
    }
  }

  const stop = () => {
    watching = false
    watchGeneration += 1
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    loading.value = false
  }
  const start = (waitForInitial = false) => {
    if (watching) return
    watching = true
    initialPolls = waitForInitial ? 10 : 0
    void refresh()
  }

  const run = async (kind: Action, execute: () => Promise<OnboardingReadinessSnapshot>) => {
    if (!watching || (kind === 'cancel' ? !cancellable.value : busy.value)) return
    const token = ++actionGeneration
    action.value = kind
    actionError.value = ''
    schedulePoll()
    try {
      const next = await execute()
      if (token === actionGeneration) {
        accept(next)
        loadError.value = ''
      }
    } catch (cause) {
      if (token === actionGeneration) actionError.value = message(cause, 'onboarding.actionFailed')
    } finally {
      if (token === actionGeneration) {
        action.value = null
        schedulePoll()
      }
    }
  }

  const cancel = () => {
    if (starting.value) return run('cancel', () => api.cancelBackend())
    const runId = snapshot.value?.runId
    if (runId) return run('cancel', () => api.cancelRun({ runId }))
  }

  return { api, snapshot, loading, loadError, actionError, action, busy, starting, cancellable, start, stop, refresh, run, cancel }
}
