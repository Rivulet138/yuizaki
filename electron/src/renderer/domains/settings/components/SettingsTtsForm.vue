<template>
  <div>
                  <div class="subsection-title">{{ t('settings.tts.sectionCharacter') }}</div>
                  <div class="form-grid">
                    <el-form-item :label="t('settings.tts.provider')">
                      <el-select :model-value="modelValue.provider" class="full-width" @change="emitField('provider', $event, { flush: true })">
                        <el-option :label="t('settings.tts.provider.genie')" value="genie-tts" />
                        <el-option :label="t('settings.tts.provider.openai')" value="openai-compatible" />
                      </el-select>
                    </el-form-item>
                    <template v-if="modelValue.provider === 'openai-compatible'">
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
                    </template>
                  </div>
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
                      <el-alert
                        v-if="selectedCharacter && !selectedCharacter.ready"
                        class="tts-character-resource-alert"
                        :title="selectedCharacter.details.join(', ')"
                        type="warning"
                        :closable="false"
                        show-icon
                      />
                    </el-form-item>
                    <el-form-item :label="t('settings.tts.modelDir')">
                      <el-input :model-value="modelValue.genie_model_dir" @input="emitField('genie_model_dir', $event)" @change="emitFlushSave" />
                    </el-form-item>
                    <el-form-item :label="t('settings.tts.lang')">
                      <el-select :model-value="modelValue.lang" class="full-width" @change="emitField('lang', $event, { flush: true })">
                        <el-option :label="t('settings.tts.lang.zh')" value="zh" />
                        <el-option :label="t('settings.tts.lang.ja')" value="ja" />
                        <el-option :label="t('settings.tts.lang.en')" value="en" />
                        <el-option :label="t('common.auto')" value="auto" />
                      </el-select>
                    </el-form-item>
                  </div>

                  <div class="subsection-title">{{ t('settings.tts.sectionReference') }}</div>
                  <div class="form-grid">
                    <el-form-item :label="t('settings.tts.referenceAudio')">
                      <el-input :model-value="modelValue.ref_audio" :placeholder="t('settings.tts.referenceAudioPlaceholder')" @input="emitField('ref_audio', $event)" @change="emitFlushSave" />
                    </el-form-item>
                    <el-form-item :label="t('settings.tts.referenceText')">
                      <el-input :model-value="modelValue.ref_text" type="textarea" :rows="2" :placeholder="t('settings.tts.referenceTextPlaceholder')" @input="emitField('ref_text', $event)" @change="emitFlushSave" />
                    </el-form-item>
                  </div>

                  <div class="subsection-title">{{ t('settings.tts.sectionInference') }}</div>
                  <div class="form-grid three">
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
                      </el-select>
                    </el-form-item>
                  </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/i18n'
import type { GenieCharacterResource } from '@/api/clients/settings-client'
import { settingsPanelTtsTokens as TTS_CONTRACT_VALUES } from '@/i18n/settingsPanelMessages'

type TtsField = 'provider' | 'base_url' | 'api_key' | 'model' | 'voice' | 'timeout' | 'response_format' | 'pcm_sample_rate' | 'genie_character' | 'genie_model_dir' | 'lang' | 'ref_audio' | 'ref_text' | 'device' | 'quality' | 'split' | 'mode' | 'save_mode'
type TtsFormModel = Partial<Record<TtsField, string | number>>

defineProps<{
  modelValue: TtsFormModel
  apiKeyStored: boolean
  apiKeyDeleting: boolean
  characters: GenieCharacterResource[]
  selectedCharacter: GenieCharacterResource | null
  characterOptionLabel: (character: GenieCharacterResource) => string
}>()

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
