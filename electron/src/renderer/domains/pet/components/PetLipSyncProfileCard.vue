<template>
  <el-card class="control-card lipsync-card" shadow="never">
    <template #header>
      <div class="card-heading">
        <span>{{ t('petControl.lipSync.title') }}</span>
        <el-tag size="small" type="info">{{ modelName ?? t('petControl.lipSync.currentModel') }}</el-tag>
      </div>
    </template>
    <label class="field-label">{{ t('petControl.lipSync.gain', { value: gain.toFixed(1) }) }}</label>
    <el-slider v-model="gain" :min="0.5" :max="12" :step="0.1" />
    <label class="field-label">{{ t('petControl.lipSync.noiseGate', { value: noiseGate.toFixed(3) }) }}</label>
    <el-slider v-model="noiseGate" :min="0" :max="0.1" :step="0.001" />
    <label class="field-label">{{ t('petControl.lipSync.maxOpen', { value: maxOpen.toFixed(2) }) }}</label>
    <el-slider v-model="maxOpen" :min="0.1" :max="1" :step="0.05" />
    <label class="field-label">{{ t('petControl.lipSync.attack', { value: attack.toFixed(2) }) }}</label>
    <el-slider v-model="attack" :min="0.05" :max="1" :step="0.05" />
    <label class="field-label">{{ t('petControl.lipSync.release', { value: release.toFixed(2) }) }}</label>
    <el-slider v-model="release" :min="0.05" :max="1" :step="0.05" />
    <div class="button-row">
      <el-button type="primary" plain :loading="operationLoading" @click="$emit('apply')">{{ t('petControl.lipSync.apply') }}</el-button>
      <el-button plain :disabled="operationLoading" @click="$emit('reset')">{{ t('petControl.lipSync.reset') }}</el-button>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { ElButton, ElCard, ElSlider, ElTag } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/slider/style/css'
import 'element-plus/es/components/tag/style/css'
import { t } from '@/i18n'

defineProps<{
  modelName?: string
  operationLoading: boolean
}>()

defineEmits<{
  apply: []
  reset: []
}>()

const gain = defineModel<number>('gain', { required: true })
const noiseGate = defineModel<number>('noiseGate', { required: true })
const maxOpen = defineModel<number>('maxOpen', { required: true })
const attack = defineModel<number>('attack', { required: true })
const release = defineModel<number>('release', { required: true })
</script>
