<template>
  <div class="inference-title-row"><div class="subsection-title">{{ t('settings.llm.sectionSampling') }}</div><el-button size="small" plain @click="emit('apply-recommended')">{{ t('settings.llm.applyRecommended') }}</el-button></div>
  <div class="inference-layout">
    <section v-if="props.generationCapabilities.parameters.temperature || props.generationCapabilities.parameters.top_p" class="inference-group">
      <h3 class="inference-group-title">{{ t('settings.llm.sectionGeneration') }}</h3>
      <div class="inference-fields">
        <div v-if="props.generationCapabilities.parameters.temperature" class="inference-field">
          <div class="inference-field-head">
            <span>{{ t('settings.llm.temperatureName') }}</span>
            <output>{{ parameterValue('temperature').toFixed(2) }}</output>
          </div>
          <el-form-item>
            <el-slider v-if="props.generationCapabilities.parameters.temperature!.min < props.generationCapabilities.parameters.temperature!.max" :model-value="parameterValue('temperature')" @update:model-value="emit('update-parameter', 'temperature', $event)" :min="props.generationCapabilities.parameters.temperature?.min" :max="props.generationCapabilities.parameters.temperature?.max" :step="0.1" :aria-label="t('settings.llm.temperatureName')" @change="emit('save-field', 'temperature', $event)" />
          </el-form-item>
        </div>
        <div v-if="props.generationCapabilities.parameters.top_p" class="inference-field">
          <div class="inference-field-head">
            <span>{{ t('settings.llm.topPName') }}</span>
            <output>{{ parameterValue('top_p').toFixed(2) }}</output>
          </div>
          <el-form-item>
            <el-slider v-if="props.generationCapabilities.parameters.top_p!.min < props.generationCapabilities.parameters.top_p!.max" :model-value="parameterValue('top_p')" @update:model-value="emit('update-parameter', 'top_p', $event)" :min="props.generationCapabilities.parameters.top_p?.min" :max="props.generationCapabilities.parameters.top_p?.max" :step="0.05" :aria-label="t('settings.llm.topPName')" @change="emit('save-field', 'top_p', $event)" />
          </el-form-item>
        </div>
      </div>
    </section>

    <section v-if="props.generationCapabilities.parameters.min_p || props.generationCapabilities.parameters.top_k" class="inference-group">
      <h3 class="inference-group-title">{{ t('settings.llm.sectionFiltering') }}</h3>
      <div class="inference-fields">
        <div v-if="props.generationCapabilities.parameters.min_p" class="inference-field">
          <div class="inference-field-head">
            <span>{{ t('settings.llm.minPName') }}</span>
            <output>{{ parameterValue('min_p').toFixed(2) }}</output>
          </div>
          <el-form-item>
            <el-slider v-if="props.generationCapabilities.parameters.min_p!.min < props.generationCapabilities.parameters.min_p!.max" :model-value="parameterValue('min_p')" @update:model-value="emit('update-parameter', 'min_p', $event)" :min="props.generationCapabilities.parameters.min_p?.min" :max="props.generationCapabilities.parameters.min_p?.max" :step="0.01" :aria-label="t('settings.llm.minPName')" @change="emit('save-field', 'min_p', $event)" />
          </el-form-item>
        </div>
        <div v-if="props.generationCapabilities.parameters.top_k" class="inference-field">
          <div class="inference-field-head">
            <span>{{ t('settings.llm.topKName') }}</span>
            <output>{{ parameterValue('top_k') }}</output>
          </div>
          <el-form-item>
            <el-input-number :model-value="parameterValue('top_k')" @update:model-value="emit('update-parameter', 'top_k', $event)" class="inference-number" :min="0" :max="props.generationCapabilities.parameters.top_k?.max" :step="1" controls-position="right" :aria-label="t('settings.llm.topKName')" @change="emit('save-field', 'top_k', $event)" />
          </el-form-item>
        </div>
      </div>
    </section>

    <section v-if="props.generationCapabilities.parameters.frequency_penalty || props.generationCapabilities.parameters.presence_penalty || props.generationCapabilities.parameters.repetition_penalty" class="inference-group inference-group-repetition">
      <h3 class="inference-group-title">{{ t('settings.llm.sectionRepetition') }}</h3>
      <div class="inference-fields">
        <div v-if="props.generationCapabilities.parameters.frequency_penalty" class="inference-field">
          <div class="inference-field-head">
            <span>{{ t('settings.llm.frequencyPenaltyName') }}</span>
            <output>{{ parameterValue('frequency_penalty').toFixed(2) }}</output>
          </div>
          <el-form-item>
            <el-slider v-if="props.generationCapabilities.parameters.frequency_penalty!.min < props.generationCapabilities.parameters.frequency_penalty!.max" :model-value="parameterValue('frequency_penalty')" @update:model-value="emit('update-parameter', 'frequency_penalty', $event)" :min="props.generationCapabilities.parameters.frequency_penalty?.min" :max="props.generationCapabilities.parameters.frequency_penalty?.max" :step="0.05" :aria-label="t('settings.llm.frequencyPenaltyName')" @change="emit('save-field', 'frequency_penalty', $event)" />
          </el-form-item>
        </div>
        <div v-if="props.generationCapabilities.parameters.presence_penalty" class="inference-field">
          <div class="inference-field-head">
            <span>{{ t('settings.llm.presencePenaltyName') }}</span>
            <output>{{ parameterValue('presence_penalty').toFixed(2) }}</output>
          </div>
          <el-form-item>
            <el-slider v-if="props.generationCapabilities.parameters.presence_penalty!.min < props.generationCapabilities.parameters.presence_penalty!.max" :model-value="parameterValue('presence_penalty')" @update:model-value="emit('update-parameter', 'presence_penalty', $event)" :min="props.generationCapabilities.parameters.presence_penalty?.min" :max="props.generationCapabilities.parameters.presence_penalty?.max" :step="0.05" :aria-label="t('settings.llm.presencePenaltyName')" @change="emit('save-field', 'presence_penalty', $event)" />
          </el-form-item>
        </div>
        <div v-if="props.generationCapabilities.parameters.repetition_penalty" class="inference-field">
          <div class="inference-field-head">
            <span>{{ t('settings.llm.repetitionPenaltyName') }}</span>
            <output>{{ parameterValue('repetition_penalty').toFixed(2) }}</output>
          </div>
          <el-form-item>
            <el-slider v-if="props.generationCapabilities.parameters.repetition_penalty!.min < props.generationCapabilities.parameters.repetition_penalty!.max" :model-value="parameterValue('repetition_penalty')" @update:model-value="emit('update-parameter', 'repetition_penalty', $event)" :min="props.generationCapabilities.parameters.repetition_penalty?.min" :max="props.generationCapabilities.parameters.repetition_penalty?.max" :step="0.05" :aria-label="t('settings.llm.repetitionPenaltyName')" @change="emit('save-field', 'repetition_penalty', $event)" />
          </el-form-item>
        </div>
      </div>
    </section>

    <section class="inference-group inference-group-limits">
      <h3 class="inference-group-title">{{ t('settings.llm.sectionLimits') }}</h3>
      <div class="inference-fields">
        <div class="inference-field">
          <div class="inference-field-head">
            <span>{{ t('settings.llm.contextTokensName') }}</span>
            <output>{{ props.modelValue.context_max_tokens }}</output>
          </div>
          <el-form-item>
            <el-input-number :model-value="props.modelValue.context_max_tokens" @update:model-value="emit('update-limit', 'context_max_tokens', $event)" class="inference-number" :min="1000" :max="2000000" :step="1000" controls-position="right" :aria-label="t('settings.llm.contextTokensName')" @change="emit('save-field', 'context_max_tokens', $event)" />
          </el-form-item>
        </div>
        <div class="inference-field">
          <div class="inference-field-head">
            <span>{{ t('settings.llm.maxOutputTokensName') }}</span>
            <output>{{ props.modelValue.default_max_output_tokens }}</output>
          </div>
          <el-form-item>
            <el-input-number :model-value="props.modelValue.default_max_output_tokens" @update:model-value="emit('update-limit', 'default_max_output_tokens', $event)" class="inference-number" :min="256" :max="128000" :step="256" controls-position="right" :aria-label="t('settings.llm.maxOutputTokensName')" @change="emit('save-field', 'default_max_output_tokens', $event)" />
          </el-form-item>
        </div>
        <div class="inference-field">
          <div class="inference-field-head">
            <span>{{ t('settings.llm.timeoutName') }}</span>
            <output>{{ props.modelValue.timeout }}</output>
          </div>
          <el-form-item>
            <el-input-number :model-value="props.modelValue.timeout" @update:model-value="emit('update-limit', 'timeout', $event)" class="inference-number" :min="10" :max="300" controls-position="right" :aria-label="t('settings.llm.timeoutName')" @change="emit('save-field', 'timeout', $event)" />
          </el-form-item>
        </div>
      </div>
    </section>
  </div></template>

<script setup lang="ts">
import { ElButton, ElFormItem, ElInputNumber, ElSlider } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/form-item/style/css'
import 'element-plus/es/components/input-number/style/css'
import 'element-plus/es/components/slider/style/css'
import { t } from '@/i18n'
import type { GenerationCapabilities, GenerationParameter } from '@/../shared/llm-generation-parameters'
import { readLlmGenerationParameter, type LlmGenerationForm } from '../llmGenerationSettings'

const props = defineProps<{
  modelValue: LlmGenerationForm
  generationCapabilities: GenerationCapabilities
}>()

const emit = defineEmits<{
  'update-parameter': [parameter: GenerationParameter, value: unknown]
  'update-limit': [field: 'context_max_tokens' | 'default_max_output_tokens' | 'timeout', value: unknown]
  'save-field': [field: keyof LlmGenerationForm, value: unknown]
  'apply-recommended': []
}>()

const parameterValue = (parameter: GenerationParameter) => (
  readLlmGenerationParameter(props.modelValue, props.generationCapabilities, parameter)
)
</script>

<style scoped src="./SettingsLlmGenerationSection.css"></style>
