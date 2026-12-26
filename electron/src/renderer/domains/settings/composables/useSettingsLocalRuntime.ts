import { settingsClient, type LocalRuntimeCandidate, type LocalRuntimeDiscoveryResponse } from '@/api/clients/settings-client'
import { useDomainRequest } from '@/shared/composables/useDomainRequest'
import type { TtsProviderPreset } from '../ttsProfile'

type SettingsPatch = Record<string, unknown>

interface SettingsLocalRuntimeDependencies {
  form: {
    asr: { provider: string; base_url: string }
    tts: { provider: TtsProviderPreset; genie_model_dir: string }
    svc: { provider: string; base_url: string }
    memory: { backend: string; qdrant_url: string }
  }
  flushPendingSave: () => Promise<boolean>
  isUnmounted: () => boolean
  captureFormDraft: () => unknown
  debouncedSave: (patch: SettingsPatch) => void
  saveActiveTtsPatch: (patch: SettingsPatch) => void
  translate: (key: string, params?: { service?: string }) => string
  notify: {
    warning: (message: string) => void
    info: (message: string) => void
    success: (message: string) => void
    error: (message: string) => void
  }
}

export const useSettingsLocalRuntime = (deps: SettingsLocalRuntimeDependencies) => {
  const { form, translate: t } = deps
  const localDiscoveryRequest = useDomainRequest<LocalRuntimeDiscoveryResponse>()

  const discoverLocalRuntime = async (): Promise<LocalRuntimeDiscoveryResponse | null> => {
    if (!(await deps.flushPendingSave()) || deps.isUnmounted() || localDiscoveryRequest.loading) return null
    const before = JSON.stringify(deps.captureFormDraft())
    const result = await localDiscoveryRequest.execute(() => settingsClient.discoverLocal())
    if (deps.isUnmounted()) return null
    if (result && before !== JSON.stringify(deps.captureFormDraft())) {
      deps.notify.info(t('settings.messages.discoveryDraftChanged'))
      return null
    }
    if (!result) {
      deps.notify.error(localDiscoveryRequest.error || t('settings.messages.localDetectFailed'))
      return null
    }
    return result
  }

  const firstReadyCandidate = (items: LocalRuntimeCandidate[] | undefined): LocalRuntimeCandidate | null => {
    return items?.find((item) => item.ok) ?? null
  }

  const warnNoLocalCandidate = (service: string) => {
    deps.notify.warning(t('settings.messages.localDetectNone', { service }))
  }

  const notifyLocalCandidateApplied = (candidate: LocalRuntimeCandidate, fallback: string) => {
    deps.notify.info(t('settings.messages.localDetectDraft', { service: candidate.label || candidate.provider || candidate.backend || fallback }))
  }

  const applyLocalAsrDiscovery = async () => {
    const discovery = await discoverLocalRuntime()
    if (!discovery) return
    const candidate = firstReadyCandidate(discovery.asr)
    if (!candidate?.base_url) {
      warnNoLocalCandidate('ASR')
      return
    }
    const provider = String(candidate.provider || 'sherpa-onnx')
    form.asr.provider = provider
    form.asr.base_url = candidate.base_url
    deps.debouncedSave({ asr: { provider, base_url: candidate.base_url } })
    notifyLocalCandidateApplied(candidate, 'ASR')
  }

  const applyLocalTtsDiscovery = async () => {
    const discovery = await discoverLocalRuntime()
    if (!discovery) return
    const candidate = firstReadyCandidate(discovery.tts)
    if (!candidate) {
      warnNoLocalCandidate('Genie TTS')
      return
    }
    form.tts.provider = 'genie-tts'
    const patch: SettingsPatch = { provider: 'genie-tts' }
    const modelDir = typeof candidate.model_dir === 'string' ? candidate.model_dir : ''
    if (modelDir && candidate.model_dir_exists) {
      form.tts.genie_model_dir = modelDir
      patch.genie_model_dir = modelDir
    }
    deps.saveActiveTtsPatch(patch)
    if (!candidate.model_dir_exists && candidate.installed) {
      deps.notify.success(t('settings.messages.localTtsLibraryDetected'))
      return
    }
    notifyLocalCandidateApplied(candidate, 'Genie TTS')
  }

  const applyLocalSvcDiscovery = async () => {
    const discovery = await discoverLocalRuntime()
    if (!discovery) return
    const candidate = firstReadyCandidate(discovery.svc)
    if (!candidate?.base_url) {
      warnNoLocalCandidate('SoulX SVC')
      return
    }
    form.svc.provider = 'soulx-service'
    form.svc.base_url = candidate.base_url
    deps.debouncedSave({ svc: { provider: 'soulx-service', base_url: candidate.base_url } })
    notifyLocalCandidateApplied(candidate, 'SoulX SVC')
  }

  const applyLocalMemoryDiscovery = async () => {
    const discovery = await discoverLocalRuntime()
    if (!discovery) return
    const candidate = firstReadyCandidate(discovery.memory)
    if (!candidate?.qdrant_url) {
      warnNoLocalCandidate('Qdrant')
      return
    }
    form.memory.backend = 'qdrant'
    form.memory.qdrant_url = candidate.qdrant_url
    deps.debouncedSave({ memory: { backend: 'qdrant', qdrant_url: candidate.qdrant_url } })
    notifyLocalCandidateApplied(candidate, 'Qdrant')
  }

  return {
    localDiscoveryRequest,
    applyLocalAsrDiscovery,
    applyLocalTtsDiscovery,
    applyLocalSvcDiscovery,
    applyLocalMemoryDiscovery,
  }
}
