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
  isConverting: Ref<boolean>
  resultAudioUrl: Ref<string>
  conversionError: Ref<string>
  conversionContext: Ref<SvcConversionContext | null>
}

export interface SvcPanelActionNotifier {
  warning: (message: string) => unknown
  success: (message: string) => unknown
  error: (message: string) => unknown
}

export interface SvcPanelActionServices {
  loadSettings: typeof settingsClient.load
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
  getReadinessMessage: () => string
  beforeAction: () => boolean | Promise<boolean>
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
  getReadinessMessage,
  beforeAction,
  isUnmounted,
  services,
}: SvcPanelActionDependencies) {
  const loadSettingsRequest = services?.loadSettings ?? settingsClient.load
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
  const startConversion = async () => {
    if (state.isConverting.value) return
    const file = state.selectedFile.value
    if (!file) {
      notify.warning(translate('svcPanel.selectAudioFirst'))
      return
    }
    const svcSettings = { ...getConfig() }
    const readinessMessage = getReadinessMessage()
    if (readinessMessage) {
      notify.warning(readinessMessage)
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
      if (!(await beforeAction())) throw new Error(translate('svcPanel.saveFailed'))
      if (isUnmounted()) return
      const saved = await loadSettingsRequest()
      if (isUnmounted()) return
      if (!sameConfig(svcSettings, saved.svc) || !sameConfig(svcSettings, getConfig())) {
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

  return { startConversion }
}
