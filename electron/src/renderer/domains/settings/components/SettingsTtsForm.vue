<template>
  <div>
    <div class="form-grid">
      <el-form-item :label="t('settings.tts.provider')">
        <el-select :model-value="modelValue.provider" class="full-width" @change="emitField('provider', $event, { flush: true })">
          <el-option :label="t('settings.tts.provider.genie')" value="genie-tts" />
          <el-option :label="t('settings.tts.provider.openai')" value="openai-compatible" />
        </el-select>
      </el-form-item>
    </div>
    <template v-if="modelValue.provider === 'openai-compatible'">
      <div class="form-grid">
        <el-form-item :label="t('settings.tts.baseUrl')">
          <el-input :model-value="modelValue.base_url" @input="emitField('base_url', $event)" @change="emitFlushSave" />
        </el-form-item>
        <el-form-item :label="t('settings.tts.apiKey')">
          <el-input :model-value="modelValue.api_key" :disabled="apiKeyDeleting" type="password" show-password autocomplete="off" @input="emitField('api_key', $event)" @change="emitFlushSave">
            <template #append>
              <el-button v-if="modelValue.api_key || apiKeyStored" text type="danger" :loading="apiKeyDeleting" :disabled="apiKeyDeleting" @click="emitClearApiKey">{{ t('settings.apiKeyClear') }}</el-button>
            </template>
          </el-input>
        </el-form-item>
        <el-form-item :label="t('settings.tts.model')">
          <el-input :model-value="modelValue.model" @input="emitField('model', $event)" @change="emitFlushSave" />
        </el-form-item>
        <el-form-item :label="t('settings.tts.voice')">
          <el-input :model-value="modelValue.voice" @input="emitField('voice', $event)" @change="emitFlushSave" />
        </el-form-item>
        <el-form-item :label="t('settings.tts.timeout')">
          <el-input-number :model-value="modelValue.timeout" :min="1" :max="300" @change="emitField('timeout', $event, { flush: true })" />
        </el-form-item>
        <el-form-item :label="t('settings.tts.responseFormat')">
          <el-select :model-value="modelValue.response_format" class="full-width" @change="emitField('response_format', $event, { flush: true })">
            <el-option :label="t('settings.tts.responseFormat.wav')" value="wav" />
            <el-option :label="t('settings.tts.responseFormat.pcm')" value="pcm" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="modelValue.response_format === 'pcm'" :label="t('settings.tts.pcmSampleRate')">
          <el-input-number :model-value="modelValue.pcm_sample_rate" :min="8000" :max="192000" :step="1000" @change="emitField('pcm_sample_rate', $event, { flush: true })" />
          <small>{{ t('settings.tts.pcmHint') }}</small>
        </el-form-item>
      </div>
      <slot name="feedback" />
    </template>
    <section v-else class="genie-settings" aria-labelledby="genie-settings-title">
      <header class="genie-header">
        <h3 id="genie-settings-title">{{ t('settings.tts.provider.genie') }}</h3>
      </header>
      <p v-if="noLocalCharacters" class="field-note" role="status">{{ t('settings.tts.noLocalCharacters') }}</p>
      <h4 class="genie-subtitle">{{ t('settings.tts.sectionCharacter') }}</h4>
      <div class="form-grid">
        <el-form-item :label="t('settings.tts.character')">
          <el-select
            :model-value="modelValue.genie_character"
            class="full-width"
            filterable
            allow-create
            default-first-option
            @change="emitSelectGenieCharacter"
          >
            <el-option
              v-for="character in characters"
              :key="character.id"
              :label="characterOptionLabel(character)"
              :value="character.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('settings.tts.lang')">
          <el-select :model-value="modelValue.lang" class="full-width" @change="emitField('lang', $event, { flush: true })">
            <el-option :label="t('settings.tts.lang.zh')" value="zh" />
            <el-option :label="t('settings.tts.lang.ja')" value="ja" />
            <el-option :label="t('settings.tts.lang.en')" value="en" />
            <el-option :label="t('common.auto')" value="auto" />
          </el-select>
        </el-form-item>
        <el-form-item class="model-dir" :label="t('settings.tts.modelDir')">
          <el-input :model-value="modelValue.genie_model_dir" @input="emitField('genie_model_dir', $event)" @change="emitFlushSave" />
          <el-button v-if="detectedModelDir" size="small" text type="primary" @click="emitField('genie_model_dir', detectedModelDir, { flush: true })">
            {{ t('settings.tts.useDetectedModel') }}
          </el-button>
        </el-form-item>
      </div>
      <h4 class="genie-subtitle">{{ t('settings.tts.sectionReference') }}</h4>
      <div class="form-grid">
        <el-form-item :label="t('settings.tts.referenceAudio')">
          <el-input :model-value="modelValue.ref_audio" :placeholder="t('settings.tts.referenceAudioPlaceholder')" @input="emitField('ref_audio', $event)" @change="emitFlushSave" />
        </el-form-item>
        <el-form-item :label="t('settings.tts.referenceText')">
          <el-input :model-value="modelValue.ref_text" type="textarea" :rows="2" :placeholder="t('settings.tts.referenceTextPlaceholder')" @input="emitField('ref_text', $event)" @change="emitFlushSave" />
        </el-form-item>
      </div>
      <h4 class="genie-subtitle">{{ t('settings.tts.sectionInference') }}</h4>
      <div class="genie-inference-grid">
        <el-form-item :label="t('settings.tts.device')">
          <el-select :model-value="modelValue.device" class="full-width" @change="emitField('device', $event, { flush: true })">
            <el-option label="CPU" value="cpu" />
            <el-option label="CUDA" value="cuda" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('settings.tts.quality')">
          <el-select :model-value="modelValue.quality" class="full-width" @change="emitField('quality', $event, { flush: true })">
            <el-option :label="t('settings.tts.quality.qualityFirst')" :value="TTS_CONTRACT_VALUES.qualityFirst" />
            <el-option :label="t('settings.tts.quality.speedFirst')" :value="TTS_CONTRACT_VALUES.speedFirst" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('settings.tts.split')">
          <el-select :model-value="modelValue.split" class="full-width" @change="emitField('split', $event, { flush: true })">
            <el-option :label="t('settings.tts.split.smart')" :value="TTS_CONTRACT_VALUES.splitSmart" />
            <el-option :label="t('settings.tts.split.disabled')" :value="TTS_CONTRACT_VALUES.splitDisabled" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('settings.tts.mode')">
          <el-select :model-value="modelValue.mode" class="full-width" @change="emitField('mode', $event, { flush: true })">
            <el-option :label="t('settings.tts.mode.serial')" :value="TTS_CONTRACT_VALUES.modeSerial" />
            <el-option v-if="modelValue.mode && modelValue.mode !== TTS_CONTRACT_VALUES.modeSerial" :label="modelValue.mode" :value="modelValue.mode" />
          </el-select>
        </el-form-item>
      </div>
      <slot name="feedback" />
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ElButton, ElFormItem, ElInput, ElInputNumber, ElOption, ElSelect } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/form-item/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/input-number/style/css'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/select/style/css'
import { t } from '@/i18n'
import type { GenieCharacterResource } from '@/api/clients/settings-client'
import { settingsPanelTtsTokens as TTS_CONTRACT_VALUES } from '@/i18n/settingsPanelMessages'
import type { TtsProfile } from '../ttsProfile'

type TtsField = keyof TtsProfile

const props = defineProps<{
  modelValue: Partial<TtsProfile>
  apiKeyStored: boolean
  apiKeyDeleting: boolean
  characters: GenieCharacterResource[]
  selectedCharacter: GenieCharacterResource | null
  noLocalCharacters: boolean
  characterOptionLabel: (character: GenieCharacterResource) => string
}>()

const detectedModelDir = computed(() => {
  const character = props.selectedCharacter
  if (!character?.ready || character.model_dir === props.modelValue.genie_model_dir) return ''
  return character.model_dir
})

const emit = defineEmits<{
  'update-field': [key: TtsField, value: unknown, options?: { flush?: boolean }]
  'flush-save': []
  'clear-api-key': []
  'select-genie-character': [value: string]
}>()

const emitField = (key: TtsField, value: unknown, options?: { flush?: boolean }) => emit('update-field', key, value, options)
const emitFlushSave = () => emit('flush-save')
const emitClearApiKey = () => emit('clear-api-key')
const emitSelectGenieCharacter = (value: string) => emit('select-genie-character', value)
</script>

<style scoped>
.genie-settings {
  padding-block-start: 12px;
  border-block-start: 1px solid var(--yui-border);
}

.genie-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  margin-block-end: 12px;
}

.genie-header h3 {
  margin: 0;
  font-size: 15px;
}

.genie-subtitle {
  margin: 0 0 8px;
  color: var(--yui-text);
  font-size: 13px;
  font-weight: 650;
}

.genie-inference-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px 16px;
  min-width: 0;
}

@media (max-width: 900px) {
  .genie-inference-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 620px) {
  .genie-inference-grid { grid-template-columns: minmax(0, 1fr); }
}

.model-dir {
  grid-column: 1 / -1;
}

.field-note {
  margin: 4px 0 8px;
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.5;
}

</style>
