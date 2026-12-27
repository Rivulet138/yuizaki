import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { describeFailure } from '@/shared/errors/describe-error'
import { t } from '@/i18n'

interface RuntimeResourceSnapshot {
  measuredAt: string
  cacheBytes: number
  totalPrivateKb: number
  processes: Array<{
    pid: number
    type: string
    privateKb: number
    workingSetKb: number
    peakWorkingSetKb: number
  }>
}

export function useInfrastructureRuntimeResources() {
  const runtimeSnapshot = ref<RuntimeResourceSnapshot | null>(null)
  const runtimeLoading = ref(false)
  const runtimeClearing = ref(false)
  const runtimeError = ref('')
  const runtimeAvailable = computed(() => Boolean(window.petApi?.runtime?.getResourceSnapshot && window.petApi?.runtime?.clearSessionCache))

  const runtimeProcesses = computed(() => [...(runtimeSnapshot.value?.processes ?? [])]
    .sort((left, right) => right.privateKb - left.privateKb)
    .slice(0, 8))

  const formatBytes = (bytes: number) => {
    const value = Math.max(0, Number(bytes) || 0)
    if (value < 1024) return `${Math.round(value)} B`
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
    if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
    return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
  }

  const runtimeProcessLabel = (type: string) => ({
    Browser: t('infrastructure.mainProcess'),
    Tab: t('infrastructure.rendererProcess'),
    GPU: t('infrastructure.gpuProcess'),
    Utility: t('infrastructure.utilityProcess'),
  }[type] || type)

  const loadRuntimeSnapshot = async () => {
    const runtime = window.petApi?.runtime
    if (!runtime || !runtimeAvailable.value || runtimeLoading.value) return
    runtimeLoading.value = true
    runtimeError.value = ''
    try {
      runtimeSnapshot.value = await runtime.getResourceSnapshot()
    } catch (error) {
      runtimeError.value = describeFailure(error, t('infrastructure.runtimeUnavailable'))
    } finally {
      runtimeLoading.value = false
    }
  }

  const clearRuntimeCache = async () => {
    const runtime = window.petApi?.runtime
    if (!runtime || !runtimeAvailable.value || runtimeClearing.value) return
    runtimeClearing.value = true
    runtimeError.value = ''
    try {
      const result = await runtime.clearSessionCache()
      ElMessage.success(`${t('infrastructure.clearCache')}: ${formatBytes(result.clearedBytes)}`)
      await loadRuntimeSnapshot()
    } catch (error) {
      runtimeError.value = describeFailure(error, t('infrastructure.cacheClearFailed'))
      ElMessage.error(runtimeError.value)
    } finally {
      runtimeClearing.value = false
    }
  }

  return {
    runtimeSnapshot,
    runtimeLoading,
    runtimeClearing,
    runtimeError,
    runtimeAvailable,
    runtimeProcesses,
    formatBytes,
    runtimeProcessLabel,
    loadRuntimeSnapshot,
    clearRuntimeCache,
  }
}
