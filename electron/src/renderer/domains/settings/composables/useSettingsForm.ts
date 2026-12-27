import { reactive, type Ref } from 'vue'
import { currentLocale, normalizeLocale } from '@/i18n'
import type { SettingsResponse } from '@/api/clients/settings-client'
import { DEFAULT_LLM_CONTEXT_MAX_TOKENS, DEFAULT_LLM_MAX_OUTPUT_TOKENS, DEFAULT_LLM_TEMPERATURE, DEFAULT_LLM_TOP_P, DEFAULT_LLM_TOP_K, DEFAULT_LLM_MIN_P, DEFAULT_LLM_FREQUENCY_PENALTY, DEFAULT_LLM_PRESENCE_PENALTY, DEFAULT_LLM_REPETITION_PENALTY, DEFAULT_LLM_TIMEOUT_SECONDS, DEFAULT_QDRANT_DOCKER_IMAGE, DEFAULT_VAD_MIN_SILENCE_MS } from '@/../shared/runtime-defaults'
import type { LlmProviderPreset } from '../llmProviders'
import { migrateLegacyLlmDefaults } from '../llmDiscovery'
import { normalizeLlmProviderValue, sanitizeLlmProfile, type LlmProfile } from '../llmProfile'
import { sanitizeTtsProfile, type TtsProfile, type TtsProviderPreset } from '../ttsProfile'
import { settingsPanelTtsTokens as TTS_CONTRACT_VALUES } from '@/i18n/settingsPanelMessages'
import type { SvcSettings } from '../components/SettingsSvcSection.vue'

export const DEFAULT_EMBEDDING_MODEL = 'Qwen/Qwen3-Embedding-0.6B'
export const SETTINGS_SECRET_MASK = '********'
const TTS_PROVIDER: TtsProviderPreset = 'genie-tts'
type QualityScorerMode = 'rule' | 'llm'
type LlmProfiles = Record<string, LlmProfile>

type SettingsFormOptions = {
  form: ReturnType<typeof createSettingsForm>
  settings: Ref<SettingsResponse | null>
  llmProfiles: LlmProfiles
  llmProviderPreset: Ref<LlmProviderPreset>
  visionApiKeyStored: Ref<boolean>
  ttsApiKeyStored: Ref<boolean>
  asrApiKeyStored: Ref<boolean>
  memoryApiKeyStored: Ref<boolean>
  llmModelAutoSelected: Ref<boolean>
  suppressModelDiscovery: Ref<boolean>
  applyLlmProfileToForm: (profile: LlmProfile) => void
  saveActiveLlmPatch: (patch: Partial<LlmProfile>) => void
  applyTtsProfileToForm: (profile: TtsProfile) => void
}

export const createSettingsForm = () => reactive({
  llm: {
    profile_id: 'custom',
    fallback_profile_ids: [] as string[],
    request_max_retries: 0,
    provider: 'custom' as LlmProviderPreset,
    base_url: '',
    api_key: '',
    model: '',
    temperature: DEFAULT_LLM_TEMPERATURE,
    top_p: DEFAULT_LLM_TOP_P,
    top_k: DEFAULT_LLM_TOP_K,
    min_p: DEFAULT_LLM_MIN_P,
    frequency_penalty: DEFAULT_LLM_FREQUENCY_PENALTY,
    presence_penalty: DEFAULT_LLM_PRESENCE_PENALTY,
    repetition_penalty: DEFAULT_LLM_REPETITION_PENALTY,
    timeout: DEFAULT_LLM_TIMEOUT_SECONDS,
    context_max_tokens: DEFAULT_LLM_CONTEXT_MAX_TOKENS,
    default_max_output_tokens: DEFAULT_LLM_MAX_OUTPUT_TOKENS,
    vision_enabled: false,
    vision_provider: 'custom' as LlmProviderPreset,
    vision_base_url: '',
    vision_api_key: '',
    vision_model: '',
    vision_timeout: 30,
    vision_detail: 'low' as 'low' | 'high' | 'auto' | 'original',
  },
  tts: {
    genie_character: '',
    genie_model_dir: '',
    ref_audio: '',
    ref_text: '',
    lang: 'ja',
    device: 'cpu' as TtsProfile['device'],
    quality: TTS_CONTRACT_VALUES.qualityFirst,
    split: TTS_CONTRACT_VALUES.splitSmart,
    mode: TTS_CONTRACT_VALUES.modeSerial,
    save_mode: TTS_CONTRACT_VALUES.saveModeDisabled,
    provider: TTS_PROVIDER as TtsProviderPreset,
    base_url: '',
    api_key: '',
    model: 'tts-1',
    voice: 'alloy',
    timeout: 60,
    response_format: 'wav' as TtsProfile['response_format'],
    pcm_sample_rate: 24000,
  },
  asr: {
    provider: 'sherpa-onnx',
    base_url: '',
    api_key: '',
    timeout: 60,
    sensevoice_model: 'iic/SenseVoiceSmall',
    sensevoice_device: 'cpu',
    sherpa_model_path: '',
    sherpa_tokens_path: '',
    sherpa_num_threads: 2,
    sherpa_provider: 'cpu',
    language: 'zh',
    vad_threshold: 0.5,
    vad_min_silence_ms: DEFAULT_VAD_MIN_SILENCE_MS,
    asr_partial_every: 15,
  },
  svc: {
    provider: 'soulx-service' as SvcSettings['provider'],
    base_url: '',
    speaker_id: 0,
    pitch: 0,
    timeout: 120,
  },
  summary: {
    trigger_messages: 24,
    keep_recent_messages: 8,
    item_max_chars: 140,
    rewrite_interval_messages: 6,
    quality_scorer_mode: 'rule' as QualityScorerMode,
    quality_score_cooldown_seconds: 300,
    quality_score_budget_per_hour: 20,
  },
  memory: {
    backend: 'sqlite',
    sqlite_path: '',
    qdrant_url: '',
    qdrant_api_key: '',
    qdrant_collection: 'memories',
    qdrant_timeout: 10,
    qdrant_auto_start: false,
    qdrant_docker_image: DEFAULT_QDRANT_DOCKER_IMAGE,
    qdrant_docker_container: 'yuizaki-qdrant',
    qdrant_docker_volume: 'yuizaki-qdrant-storage',
    embedding_model: DEFAULT_EMBEDDING_MODEL,
    reranker_enabled: false,
    reranker_model: 'BAAI/bge-reranker-v2-m3',
    reranker_candidate_count: 32,
  },
  system: {
    language: 'zh-CN',
    theme: 'light',
  },
})

export type SettingsForm = ReturnType<typeof createSettingsForm>

export const useSettingsForm = (options: SettingsFormOptions) => {
  const {
    form, settings, llmProfiles, llmProviderPreset, visionApiKeyStored,
    ttsApiKeyStored, asrApiKeyStored, memoryApiKeyStored, llmModelAutoSelected,
    suppressModelDiscovery, applyLlmProfileToForm, saveActiveLlmPatch, applyTtsProfileToForm,
  } = options
  const clearReactiveRecord = (record: Record<string, unknown>) => {
    Object.keys(record).forEach((key) => {
      delete record[key]
    })
  }

  const hydrateForm = (s = settings.value) => {
    if (!s) return
    suppressModelDiscovery.value = true
    const migrationVersionKey = 'yuizaki.llm.inference-defaults-version'
    const shouldMigrateLegacyDefaults = window.localStorage.getItem(migrationVersionKey) !== 'gpt-6.1-sol-v1'
    let migratedLegacyDefaults = false

    if (s.llm) {
      clearReactiveRecord(llmProfiles as Record<string, unknown>)
      for (const [key, profile] of Object.entries(s.llm.profiles || {})) {
        const provider = normalizeLlmProviderValue(profile?.provider || key, profile?.base_url || '')
        const normalizedProfile = sanitizeLlmProfile(provider, profile as Partial<LlmProfile>)
        const migrationPatch = shouldMigrateLegacyDefaults
          ? migrateLegacyLlmDefaults(normalizedProfile as unknown as Record<string, unknown>)
          : {}
        Object.assign(normalizedProfile, migrationPatch)
        migratedLegacyDefaults ||= Object.keys(migrationPatch).length > 0
        llmProfiles[key] = normalizedProfile
      }
      const activeProvider = normalizeLlmProviderValue(s.llm.provider, s.llm.base_url)
      form.llm.profile_id = s.llm.profile_id || activeProvider
      form.llm.fallback_profile_ids = [...(s.llm.fallback_profile_ids || [])]
      form.llm.request_max_retries = s.llm.request_max_retries || 0
      const normalizedActiveProfile = sanitizeLlmProfile(activeProvider, {
        ...(llmProfiles[form.llm.profile_id] || {}),
        provider: activeProvider,
        base_url: s.llm.base_url ?? '',
        api_key: s.llm.api_key ?? '',
        model: s.llm.model ?? '',
        temperature: s.llm.temperature ?? DEFAULT_LLM_TEMPERATURE,
        top_p: s.llm.top_p ?? DEFAULT_LLM_TOP_P,
        top_k: s.llm.top_k ?? DEFAULT_LLM_TOP_K,
        min_p: s.llm.min_p ?? DEFAULT_LLM_MIN_P,
        frequency_penalty: s.llm.frequency_penalty ?? DEFAULT_LLM_FREQUENCY_PENALTY,
        presence_penalty: s.llm.presence_penalty ?? DEFAULT_LLM_PRESENCE_PENALTY,
        repetition_penalty: s.llm.repetition_penalty ?? DEFAULT_LLM_REPETITION_PENALTY,
        timeout: s.llm.timeout ?? DEFAULT_LLM_TIMEOUT_SECONDS,
        context_max_tokens: s.llm.context_max_tokens ?? DEFAULT_LLM_CONTEXT_MAX_TOKENS,
        default_max_output_tokens: s.llm.default_max_output_tokens ?? DEFAULT_LLM_MAX_OUTPUT_TOKENS,
      })
      const activeMigrationPatch = shouldMigrateLegacyDefaults
        ? migrateLegacyLlmDefaults(normalizedActiveProfile as unknown as Record<string, unknown>) as Partial<LlmProfile>
        : {}
      const activeProfile = { ...normalizedActiveProfile, ...activeMigrationPatch }
      migratedLegacyDefaults ||= Object.keys(activeMigrationPatch).length > 0
      llmProfiles[form.llm.profile_id] = activeProfile
      llmProviderPreset.value = activeProvider
      applyLlmProfileToForm(activeProfile)
      form.llm.vision_enabled = s.llm.vision_enabled ?? false
      form.llm.vision_provider = normalizeLlmProviderValue(s.llm.vision_provider, s.llm.vision_base_url)
      form.llm.vision_base_url = s.llm.vision_base_url ?? ''
      const visionApiKey = s.llm.vision_api_key ?? ''
      visionApiKeyStored.value = Boolean(visionApiKey)
      form.llm.vision_api_key = visionApiKey === SETTINGS_SECRET_MASK ? '' : visionApiKey
      form.llm.vision_model = s.llm.vision_model ?? ''
      form.llm.vision_timeout = s.llm.vision_timeout ?? 30
      form.llm.vision_detail = s.llm.vision_detail ?? 'low'
      llmModelAutoSelected.value = false
      if (shouldMigrateLegacyDefaults) {
        if (migratedLegacyDefaults) saveActiveLlmPatch(activeMigrationPatch)
        window.localStorage.setItem(migrationVersionKey, 'gpt-6.1-sol-v1')
      }
    }

    if (s.tts) {
      const ttsApiKey = s.tts.api_key || ''
      const ttsMasked = ttsApiKey === SETTINGS_SECRET_MASK
      ttsApiKeyStored.value = ttsMasked || Boolean(ttsApiKey.trim())
      const activeProfile = sanitizeTtsProfile({
        genie_character: s.tts.genie_character ?? '',
        genie_model_dir: s.tts.genie_model_dir || '',
        ref_audio: s.tts.ref_audio ?? '',
        ref_text: s.tts.ref_text ?? '',
        lang: s.tts.lang || 'ja',
        device: s.tts.device || 'cpu',
        quality: s.tts.quality || TTS_CONTRACT_VALUES.qualityFirst,
        split: s.tts.split || TTS_CONTRACT_VALUES.splitSmart,
        mode: s.tts.mode || TTS_CONTRACT_VALUES.modeSerial,
        save_mode: s.tts.save_mode || TTS_CONTRACT_VALUES.saveModeDisabled,
        provider: s.tts.provider === 'openai-compatible' ? 'openai-compatible' : TTS_PROVIDER,
        base_url: s.tts.base_url || '',
        api_key: ttsMasked ? '' : ttsApiKey,
        model: s.tts.model || 'tts-1',
        voice: s.tts.voice || 'alloy',
        timeout: s.tts.timeout ?? 60,
        response_format: s.tts.response_format ?? 'wav',
        pcm_sample_rate: s.tts.pcm_sample_rate ?? 24000,
      })
      applyTtsProfileToForm(activeProfile)
    }

    if (s.asr) {
      const asrApiKey = s.asr.api_key || ''
      asrApiKeyStored.value = asrApiKey === SETTINGS_SECRET_MASK || Boolean(asrApiKey.trim())
      form.asr.provider = s.asr.provider || 'sherpa-onnx'
      form.asr.base_url = s.asr.base_url ?? ''
      form.asr.api_key = asrApiKey === SETTINGS_SECRET_MASK ? '' : asrApiKey
      form.asr.timeout = s.asr.timeout ?? 60
      form.asr.sensevoice_model = s.asr.sensevoice_model || 'iic/SenseVoiceSmall'
      form.asr.sensevoice_device = s.asr.sensevoice_device || 'cpu'
      form.asr.sherpa_model_path = s.asr.sherpa_model_path || ''
      form.asr.sherpa_tokens_path = s.asr.sherpa_tokens_path || ''
      form.asr.sherpa_num_threads = s.asr.sherpa_num_threads ?? 2
      form.asr.sherpa_provider = s.asr.sherpa_provider || 'cpu'
    form.asr.language = s.asr.language || 'zh'
      form.asr.vad_threshold = s.asr.vad_threshold ?? 0.5
      form.asr.vad_min_silence_ms = s.asr.vad_min_silence_ms ?? DEFAULT_VAD_MIN_SILENCE_MS
      form.asr.asr_partial_every = s.asr.asr_partial_every ?? 15
    }

    if (s.svc) {
      form.svc.provider = s.svc.provider || 'soulx-service'
      form.svc.base_url = s.svc.base_url ?? ''
      form.svc.speaker_id = s.svc.speaker_id ?? 0
      form.svc.pitch = s.svc.pitch ?? 0
      form.svc.timeout = s.svc.timeout ?? 120
    }

    if (s.summary) {
      form.summary.trigger_messages = s.summary.trigger_messages ?? 24
      form.summary.keep_recent_messages = s.summary.keep_recent_messages ?? 8
      form.summary.item_max_chars = s.summary.item_max_chars ?? 140
      form.summary.rewrite_interval_messages = s.summary.rewrite_interval_messages ?? 6
      form.summary.quality_scorer_mode = s.summary.quality_scorer_mode ?? 'rule'
      form.summary.quality_score_cooldown_seconds = s.summary.quality_score_cooldown_seconds ?? 300
      form.summary.quality_score_budget_per_hour = s.summary.quality_score_budget_per_hour ?? 20
    }

    if (s.memory) {
      form.memory.backend = s.memory.backend ?? 'sqlite'
      form.memory.sqlite_path = s.memory.sqlite_path ?? ''
      form.memory.qdrant_url = s.memory.qdrant_url ?? ''
      const memoryApiKey = s.memory.qdrant_api_key ?? ''
      memoryApiKeyStored.value = memoryApiKey === SETTINGS_SECRET_MASK || Boolean(memoryApiKey.trim())
      form.memory.qdrant_api_key = memoryApiKey === SETTINGS_SECRET_MASK ? '' : memoryApiKey
      form.memory.qdrant_collection = s.memory.qdrant_collection ?? 'memories'
      form.memory.qdrant_timeout = s.memory.qdrant_timeout ?? 10
      form.memory.qdrant_auto_start = s.memory.qdrant_auto_start ?? false
      form.memory.qdrant_docker_image = s.memory.qdrant_docker_image ?? DEFAULT_QDRANT_DOCKER_IMAGE
      form.memory.qdrant_docker_container = s.memory.qdrant_docker_container ?? 'yuizaki-qdrant'
      form.memory.qdrant_docker_volume = s.memory.qdrant_docker_volume ?? 'yuizaki-qdrant-storage'
      form.memory.embedding_model = s.memory.embedding_model ?? DEFAULT_EMBEDDING_MODEL
      form.memory.reranker_enabled = s.memory.reranker_enabled ?? false
      form.memory.reranker_model = s.memory.reranker_model ?? 'BAAI/bge-reranker-v2-m3'
      form.memory.reranker_candidate_count = s.memory.reranker_candidate_count ?? 32
    }

    if (s.system) {
      form.system.language = normalizeLocale(s.system.language || currentLocale.value)
      form.system.theme = s.system.theme || 'light'
    }

    suppressModelDiscovery.value = false
  }

  return { form, hydrateForm }
}
