import { defineStore } from 'pinia'
import { ref } from 'vue'
import { systemClient } from '@/api/client'
import type { HttpClientError } from '@/api/clients/http-client'
import { t } from '@/i18n'

export type VisualPerceptionPhase = 'disabled' | 'waiting' | 'capturing' | 'ready' | 'error'
export type VisualAnalysisStatus = 'unavailable' | 'pending' | 'cached' | 'ready' | 'empty' | 'error' | null

const isHealthyPythonPayload = (data: unknown): boolean => {
  if (!data || typeof data !== 'object') return false
  const payload = data as Record<string, unknown>
  return payload['status'] === 'healthy' ||
    payload['status'] === 'ok' ||
    payload['healthy'] === true ||
    payload['ok'] === true
}

const isHealthyControlPayload = (data: unknown): boolean => {
  if (!data || typeof data !== 'object') return false
  const payload = data as Record<string, unknown>
  return payload['status'] === 'ok' || payload['healthy'] === true || payload['ok'] === true
}

export const useSystemStore = defineStore('system', () => {
  const controlRunning = ref(false)
  const pythonRunning = ref(false)
  const wsConnected = ref(false)
  const sioConnected = ref(false)
  const statusChecked = ref(false)
  const controlHealthError = ref<string | null>(null)
  const pythonHealthError = ref<string | null>(null)
  const controlLastHealthyAt = ref<number | null>(null)
  const pythonLastHealthyAt = ref<number | null>(null)
  const visualPerceptionPhase = ref<VisualPerceptionPhase>('waiting')
  const visualPerceptionLastFrameAt = ref<number | null>(null)
  const visualPerceptionFrameId = ref<string | null>(null)
  const visualPerceptionError = ref<string | null>(null)
  const visualAnalysisStatus = ref<VisualAnalysisStatus>(null)
  const visualAnalysisReason = ref<string | null>(null)
  const visualAnalysisAttempts = ref(0)
  const visualAnalysisSkipped = ref(0)
  const visualChangeScore = ref<number | null>(null)
  const visualCaptureReason = ref<string | null>(null)
  const visualAnalysisLatencyMs = ref<number | null>(null)

  let statusTimer: ReturnType<typeof setTimeout> | null = null
  let healthCheckGeneration = 0
  let healthCheckInFlight = false
  let pendingHealthCheck: (() => void) | null = null
  let visibilityHandler: (() => void) | null = null
  let serviceCheckSequence = 0
  let serviceCheck: Promise<void> | null = null

  const checkControlByHttp = async (): Promise<{ healthy: boolean; error: string | null }> => {
    try {
      const data = await systemClient.controlHealth()
      const healthy = isHealthyControlPayload(data)
      return {
        healthy,
        error: healthy ? null : 'Control server returned an unhealthy payload',
      }
    } catch (error) {
      const clientError = error as HttpClientError
      return {
        healthy: false,
        error: error instanceof Error ? error.message : clientError?.code || 'Control server is unavailable',
      }
    }
  }

  const checkPythonByHttp = async (): Promise<{ healthy: boolean; error: string | null }> => {
    try {
      const data = await systemClient.pythonHealth()
      const healthy = isHealthyPythonPayload(data)
      return {
        healthy,
        error: healthy ? null : 'Python backend returned an unhealthy payload',
      }
    } catch (error) {
      const clientError = error as HttpClientError
      return {
        healthy: false,
        error: error instanceof Error ? error.message : clientError?.code || 'Python backend is unavailable',
      }
    }
  }

  const refreshServiceStatus = (force = false): Promise<void> => {
    if (serviceCheck && !force) return serviceCheck
    const sequence = ++serviceCheckSequence
    serviceCheck = Promise.all([checkControlByHttp(), checkPythonByHttp()]).then(([control, python]) => {
      if (sequence !== serviceCheckSequence) return
      const checkedAt = Date.now()
      controlRunning.value = control.healthy
      controlHealthError.value = control.error
      if (control.healthy) controlLastHealthyAt.value = checkedAt
      pythonRunning.value = python.healthy
      pythonHealthError.value = python.error
      if (python.healthy) pythonLastHealthyAt.value = checkedAt
      statusChecked.value = true
    }).finally(() => {
      if (sequence === serviceCheckSequence) serviceCheck = null
    })
    return serviceCheck
  }

  const startHealthCheck = (
    checkWs: () => boolean,
    checkSio: () => boolean,
  ) => {
    healthCheckGeneration += 1
    const generation = healthCheckGeneration
    let consecutiveFailures = 0
    const clearTimer = () => {
      if (!statusTimer) return
      clearTimeout(statusTimer)
      statusTimer = null
    }
    clearTimer()
    if (visibilityHandler) document.removeEventListener('visibilitychange', visibilityHandler)

    const runHealthCheck = async () => {
      if (generation !== healthCheckGeneration || document.hidden) return
      if (healthCheckInFlight) {
        pendingHealthCheck = () => void runHealthCheck()
        return
      }
      healthCheckInFlight = true
      wsConnected.value = checkWs()
      sioConnected.value = checkSio()
      try {
        await refreshServiceStatus()
      } finally {
        healthCheckInFlight = false
      }
      const pending = pendingHealthCheck
      pendingHealthCheck = null
      if (pending) {
        pending()
        return
      }
      if (generation !== healthCheckGeneration || document.hidden) return
      const healthy = controlRunning.value && pythonRunning.value
      const failureDelays = [5_000, 10_000, 30_000]
      const delay = healthy ? 30_000 : failureDelays[Math.min(consecutiveFailures, failureDelays.length - 1)]!
      consecutiveFailures = healthy ? 0 : consecutiveFailures + 1
      statusTimer = setTimeout(() => {
        statusTimer = null
        void runHealthCheck()
      }, delay)
    }

    visibilityHandler = () => {
      clearTimer()
      if (!document.hidden) void runHealthCheck()
    }
    document.addEventListener('visibilitychange', visibilityHandler)
    void runHealthCheck()
  }

  const refreshStatus = async (
    checkWs: () => boolean,
    checkSio: () => boolean,
  ) => {
    wsConnected.value = checkWs()
    sioConnected.value = checkSio()
    await refreshServiceStatus()
  }

  const stopHealthCheck = () => {
    healthCheckGeneration += 1
    serviceCheckSequence += 1
    serviceCheck = null
    pendingHealthCheck = null
    if (statusTimer) {
      clearTimeout(statusTimer)
      statusTimer = null
    }
    if (visibilityHandler) {
      document.removeEventListener('visibilitychange', visibilityHandler)
      visibilityHandler = null
    }
    wsConnected.value = false
    sioConnected.value = false
    statusChecked.value = false
    controlHealthError.value = null
    pythonHealthError.value = null
  }

  const setVisualPerceptionEnabled = (enabled: boolean) => {
    visualPerceptionPhase.value = enabled ? 'waiting' : 'disabled'
    visualPerceptionError.value = null
    if (!enabled) {
      visualPerceptionFrameId.value = null
      visualAnalysisStatus.value = null
      visualAnalysisReason.value = null
      visualAnalysisAttempts.value = 0
      visualAnalysisSkipped.value = 0
      visualChangeScore.value = null
      visualCaptureReason.value = null
      visualAnalysisLatencyMs.value = null
    }
  }

  const markVisualPerceptionCapturing = () => {
    visualPerceptionPhase.value = 'capturing'
    visualPerceptionError.value = null
  }

  const markVisualPerceptionReady = (
    frameId?: string | null,
    receivedAt?: number | null,
    diagnostics?: {
      analysisStatus?: VisualAnalysisStatus
      analysisReason?: string | null
      analysisAttempts?: number | null
      analysisSkipped?: number | null
      changeScore?: number | null
      captureReason?: string | null
      analysisLatencyMs?: number | null
    },
  ) => {
    visualPerceptionPhase.value = 'ready'
    visualPerceptionFrameId.value = frameId || null
    visualPerceptionLastFrameAt.value = receivedAt && Number.isFinite(receivedAt)
      ? Math.round(receivedAt * (receivedAt < 10_000_000_000 ? 1000 : 1))
      : Date.now()
    visualPerceptionError.value = null
    visualAnalysisStatus.value = diagnostics?.analysisStatus ?? null
    visualAnalysisReason.value = diagnostics?.analysisReason || null
    visualAnalysisAttempts.value = Number.isFinite(diagnostics?.analysisAttempts)
      ? Math.max(0, Math.round(diagnostics?.analysisAttempts ?? 0))
      : 0
    visualAnalysisSkipped.value = Number.isFinite(diagnostics?.analysisSkipped)
      ? Math.max(0, Math.round(diagnostics?.analysisSkipped ?? 0))
      : 0
    visualChangeScore.value = Number.isFinite(diagnostics?.changeScore)
      ? Math.max(0, Math.min(1, diagnostics?.changeScore ?? 0))
      : null
    visualCaptureReason.value = diagnostics?.captureReason || null
    visualAnalysisLatencyMs.value = Number.isFinite(diagnostics?.analysisLatencyMs)
      ? Math.max(0, diagnostics?.analysisLatencyMs ?? 0)
      : null
  }

  const markVisualPerceptionError = (message: string) => {
    visualPerceptionPhase.value = 'error'
    visualPerceptionError.value = message || t('misc.realtimeVisionUnavailable')
  }

  return {
    controlRunning,
    pythonRunning,
    wsConnected,
    sioConnected,
    statusChecked,
    controlHealthError,
    pythonHealthError,
    controlLastHealthyAt,
    pythonLastHealthyAt,
    visualPerceptionPhase,
    visualPerceptionLastFrameAt,
    visualPerceptionFrameId,
    visualPerceptionError,
    visualAnalysisStatus,
    visualAnalysisReason,
    visualAnalysisAttempts,
    visualAnalysisSkipped,
    visualChangeScore,
    visualCaptureReason,
    visualAnalysisLatencyMs,
    startHealthCheck,
    refreshServiceStatus,
    refreshStatus,
    stopHealthCheck,
    setVisualPerceptionEnabled,
    markVisualPerceptionCapturing,
    markVisualPerceptionReady,
    markVisualPerceptionError,
  }
})

export const __test__ = {
  isHealthyControlPayload,
  isHealthyPythonPayload,
}
