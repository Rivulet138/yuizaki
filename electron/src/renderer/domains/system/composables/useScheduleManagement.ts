import { computed, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { t } from '@/i18n'
import type { useSystemDomain } from './useSystemDomain'

type SystemDomain = ReturnType<typeof useSystemDomain>

export function useScheduleManagement(domain: SystemDomain) {
  const scheduleForm = reactive({ name: '', prompt: '', run_after_seconds: 60, interval_seconds: 300 })
  const removingScheduleIds = ref(new Set<string>())
  const togglingScheduleIds = ref(new Set<string>())
  const runningScheduleIds = ref(new Set<string>())
  const cancellingScheduleIds = ref(new Set<string>())

  const addPending = (setRef: typeof removingScheduleIds, key: string) => {
    setRef.value = new Set(setRef.value).add(key)
  }
  const removePending = (setRef: typeof removingScheduleIds, key: string) => {
    const next = new Set(setRef.value)
    next.delete(key)
    setRef.value = next
  }

  const isScheduleBusy = (taskId: string) => (
    removingScheduleIds.value.has(taskId)
    || togglingScheduleIds.value.has(taskId)
    || runningScheduleIds.value.has(taskId)
    || cancellingScheduleIds.value.has(taskId)
  )
  const isScheduleActive = (status?: string | null) => status === 'queued' || status === 'running'
  const isScheduleRetryable = (status?: string | null) => Boolean(status && (status.startsWith('error:') || status.startsWith('interrupted:')))
  const createScheduleLoading = computed(() => domain.createOnceScheduleRequest.loading || domain.createIntervalScheduleRequest.loading)
  const scheduleMutationError = computed(() => (
    domain.createOnceScheduleRequest.error
    || domain.createIntervalScheduleRequest.error
    || domain.removeScheduleRequest.error
    || domain.toggleScheduleRequest.error
    || domain.runScheduleNowRequest.error
    || domain.cancelScheduleRequest.error
  ))

  const submitOnceSchedule = async () => {
    if (!scheduleForm.prompt.trim()) return
    const result = await domain.createOnceSchedule({ name: scheduleForm.name.trim() || 'once-task', prompt: scheduleForm.prompt.trim(), run_after_seconds: scheduleForm.run_after_seconds })
    if (result?.ok) ElMessage.success(t('trace.message.onceCreated'))
  }
  const submitIntervalSchedule = async () => {
    if (!scheduleForm.prompt.trim()) return
    const result = await domain.createIntervalSchedule({ name: scheduleForm.name.trim() || 'interval-task', prompt: scheduleForm.prompt.trim(), interval_seconds: scheduleForm.interval_seconds })
    if (result?.ok) ElMessage.success(t('trace.message.intervalCreated'))
  }
  const removeScheduleItem = async (taskId: string) => {
    const task = domain.schedules.value.find(item => item.id === taskId)
    try {
      await ElMessageBox.confirm(
        t('trace.confirm.deleteBody', { name: task?.name || taskId }),
        t('trace.confirm.deleteTitle'),
        { confirmButtonText: t('trace.confirm.deleteConfirm'), cancelButtonText: t('trace.confirm.cancel'), type: 'warning' },
      )
    } catch {
      return
    }
    addPending(removingScheduleIds, taskId)
    try {
      const result = await domain.removeSchedule(taskId)
      if (result?.ok) ElMessage.success(t('trace.message.scheduleDeleted'))
    } finally {
      removePending(removingScheduleIds, taskId)
    }
  }
  const toggleScheduleItem = async (taskId: string, enabled: boolean) => {
    addPending(togglingScheduleIds, taskId)
    try {
      const result = await domain.toggleSchedule(taskId, enabled)
      if (result?.ok) ElMessage.success(enabled ? t('trace.message.scheduleEnabled') : t('trace.message.scheduleDisabled'))
    } finally {
      removePending(togglingScheduleIds, taskId)
    }
  }
  const runScheduleItemNow = async (taskId: string) => {
    addPending(runningScheduleIds, taskId)
    try {
      const result = await domain.runScheduleNow(taskId)
      if (result?.ok) {
        ElMessage.success(t('trace.message.scheduleQueued'))
        await domain.loadAgentTrace()
      }
    } finally {
      removePending(runningScheduleIds, taskId)
    }
  }
  const cancelScheduleItem = async (taskId: string) => {
    addPending(cancellingScheduleIds, taskId)
    try {
      const result = await domain.cancelSchedule(taskId)
      if (result?.ok) {
        ElMessage.success(t('trace.message.scheduleStopped'))
        await domain.loadAgentTrace()
      }
    } finally {
      removePending(cancellingScheduleIds, taskId)
    }
  }

  return {
    scheduleForm, removingScheduleIds, runningScheduleIds, cancellingScheduleIds,
    isScheduleBusy, isScheduleActive, isScheduleRetryable, createScheduleLoading, scheduleMutationError,
    submitOnceSchedule, submitIntervalSchedule, removeScheduleItem, toggleScheduleItem, runScheduleItemNow, cancelScheduleItem,
  }
}
