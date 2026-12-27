import { ElMessage } from 'element-plus'
import { t } from '@/i18n'
import { API_ORIGIN, requestJson, resolveBackendUrl } from '@/api/clients/http-client'
import { settingsClient, type SettingsResponse } from '@/api/clients/settings-client'
import { describeFailure } from '@/shared/errors/describe-error'
import type { Ref } from 'vue'

interface SvcConvertResponse {
  status?: string
  audio_url?: string
  url?: string
  error?: string
}

export interface SvcConversionContext {
  requestId: string
  fileName: string
  startedAt: string
  config: SettingsResponse['svc']
}

export interface SvcPanelActionState {
  selectedFile: Ref<File | null>
  svcCheckState: Ref<'idle' | 'checking' | 'ready' | 'error'>
  isConverting: Ref<boolean>
  resultAudioUrl: Ref<string>
  conversionError: Ref<string>
  svcCheckError: Ref<string>
  conversionContext: Ref<SvcConversionContext | null>
}

export interface SvcPanelActionNotifier {
  warning: (message: string) => unknown
  success: (message: string) => unknown
  error: (message: string) => unknown
}

export interface SvcPanelActionServices {
  loadSettings: typeof settingsClient.load
  testSvc: typeof settingsClient.testSvc
  requestJson: typeof requestJson
  apiOrigin: string
  resolveBackendUrl: typeof resolveBackendUrl
  notify: SvcPanelActionNotifier
  translate: typeof t
  describeFailure: typeof describeFailure
}

interface SvcPanelActionDependencies {
  state: SvcPanelActionState
  getConfig: () => SettingsResponse['svc']
  getActiveConfig: () => SettingsResponse['svc']
  getReadinessMessage: () => string
  beforeAction?: () => boolean | Promise<boolean>
  applySettings: (settings: SettingsResponse) => void
  isUnmounted: () => boolean
  services?: Partial<SvcPanelActionServices>
}

const sameConfig = (left: SettingsResponse['svc'], right: SettingsResponse['svc']) =>
  left.provider === right.provider && left.base_url === right.base_url &&
  left.speaker_id === right.speaker_id && left.pitch === right.pitch && left.timeout === right.timeout

const conversionRequestTimeoutMs = (configuredSeconds: number | undefined): number => {
  const seconds = Number(configuredSeconds)
  if (!Number.isFinite(seconds)) return 120_000
  return Math.max(12_000, Math.min(905_000, Math.ceil(seconds * 1000) + 5_000))
}

export function useSvcPanelActions({
  state,
  getConfig,
  getActiveConfig,
  getReadinessMessage,
  beforeAction,
  applySettings,
  isUnmounted,
  services,
}: SvcPanelActionDependencies) {
  const loadSettingsRequest = services?.loadSettings ?? settingsClient.load
  const testSvcRequest = services?.testSvc ?? settingsClient.testSvc
  const sendRequest = services?.requestJson ?? requestJson
  const apiOrigin = services?.apiOrigin ?? API_ORIGIN
  const resolveAudioUrl = services?.resolveBackendUrl ?? resolveBackendUrl
  const translate = services?.translate ?? t
  const formatFailure = services?.describeFailure ?? describeFailure
  const notify = services?.notify ?? {
    warning: (message: string) => ElMessage.warning(message),
    success: (message: string) => ElMessage.success(message),
    error: (message: string) => ElMessage.error(message),
  }
  const normalizeAudioUrl = async (audioUrl: string) => {
    if (!audioUrl) return ''
    if (audioUrl.startsWith('http://') || audioUrl.startsWith('https://')) return audioUrl
    return resolveAudioUrl(audioUrl)
  }
  let serviceCheckSequence = 0
  let settingsLoadSequence = 0

  const runBeforeAction = async () => {
    if (!beforeAction) return true
    try {
      return await beforeAction()
    } catch (error) {
      state.conversionError.value = formatFailure(error, translate('svcPanel.saveFailed'))
      return false
    }
  }

  const loadSettings = async () => {
    const requestId = ++settingsLoadSequence
    try {
      const settings = await loadSettingsRequest()
      if (isUnmounted() || requestId !== settingsLoadSequence) return
      applySettings(settings)
    } catch (error) {
      if (isUnmounted() || requestId !== settingsLoadSequence) return
      notify.error(formatFailure(error, translate('svcPanel.loadFailed')))
    }
  }

  const testService = async () => {
    const svcSettings = { ...getConfig() }
    if (svcSettings.provider === 'disabled' || !svcSettings.base_url.trim()) {
      state.svcCheckError.value = getReadinessMessage() || translate('svcPanel.configureEndpointFirst')
      return
    }
    const requestId = ++serviceCheckSequence
    state.svcCheckState.value = 'checking'
    state.svcCheckError.value = ''
    try {
      if (!(await runBeforeAction())) throw new Error(state.conversionError.value || translate('svcPanel.saveFailed'))
      const saved = await loadSettingsRequest()
      if (isUnmounted() || requestId !== serviceCheckSequence) return
      if (!sameConfig(svcSettings, saved.svc)) throw new Error(translate('svcPanel.saveFailed'))
      const result = await testSvcRequest()
      if (isUnmounted() || requestId !== serviceCheckSequence || !sameConfig(svcSettings, getActiveConfig())) return
      const ready = result.ok === true && result.ready === true && result.reachable === true
      state.svcCheckState.value = ready ? 'ready' : 'error'
      if (ready) notify.success(result.message || translate('svcPanel.serviceReachable'))
      else state.svcCheckError.value = result.message || translate('svcPanel.serviceUnavailable')
    } catch (error) {
      if (isUnmounted() || requestId !== serviceCheckSequence) return
      state.svcCheckState.value = 'error'
      state.svcCheckError.value = formatFailure(error, translate('svcPanel.serviceUnavailable'))
    }
  }

  const startConversion = async () => {
    if (state.isConverting.value) return
    const file = state.selectedFile.value
    if (!file) {
      notify.warning(translate('svcPanel.selectAudioFirst'))
      return
    }
    const svcSettings = { ...getConfig() }
    if (svcSettings.provider === 'disabled' || !svcSettings.base_url.trim()) {
      notify.warning(getReadinessMessage() || translate('svcPanel.waitingService'))
      return
    }
    state.isConverting.value = true
    state.resultAudioUrl.value = ''
    state.conversionError.value = ''
    const context: SvcConversionContext = {
      requestId: crypto.randomUUID(),
      fileName: file.name,
      startedAt: new Date().toISOString(),
      config: svcSettings,
    }
    state.conversionContext.value = context
    try {
      if (!(await runBeforeAction())) throw new Error(state.conversionError.value || translate('svcPanel.saveFailed'))
      const saved = await loadSettingsRequest()
      if (isUnmounted()) return
      if (!sameConfig(svcSettings, saved.svc) || !sameConfig(svcSettings, getActiveConfig())) {
        throw new Error(translate('svcPanel.saveFailed'))
      }
      const formData = new FormData()
      formData.append('file', file)
      formData.append('speaker_id', String(svcSettings.speaker_id))
      formData.append('pitch', String(svcSettings.pitch))
      const result = await sendRequest<SvcConvertResponse>(`${apiOrigin}/svc/convert`, {
        method: 'POST',
        body: formData,
        headers: { 'x-trace-id': context.requestId },
        timeoutMs: conversionRequestTimeoutMs(svcSettings.timeout),
      })
      if (isUnmounted()) return
      if (result.status === 'error') throw new Error(result.error || translate('svcPanel.requestFailed', { status: 'error' }))
      const audioUrl = await normalizeAudioUrl(result.audio_url || result.url || '')
      if (isUnmounted()) return
      if (!audioUrl) throw new Error(translate('svcPanel.requestDoneNoAudio'))
      state.resultAudioUrl.value = audioUrl
      notify.success(translate('svcPanel.svcComplete'))
    } catch (error) {
      if (isUnmounted()) return
      state.conversionError.value = formatFailure(error, translate('svcPanel.serviceUnavailable'))
      notify.error(state.conversionError.value)
    } finally {
      if (!isUnmounted()) state.isConverting.value = false
    }
  }

  const invalidateServiceCheck = () => {
    serviceCheckSequence += 1
    state.svcCheckState.value = 'idle'
  }

  const invalidate = () => {
    settingsLoadSequence += 1
    invalidateServiceCheck()
  }

  return {
    loadSettings,
    testService,
    startConversion,
    invalidate,
    invalidateServiceCheck,
  }
}
