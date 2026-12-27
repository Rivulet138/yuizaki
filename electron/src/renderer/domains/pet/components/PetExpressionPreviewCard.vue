<template>
  <el-card class="control-card expression-card" shadow="never">
    <template #header>
      <div class="card-heading">
        <span>{{ t('petControl.expression.title') }}</span>
      </div>
    </template>
    <label class="field-label">{{ t('petControl.expression.emotionPreset') }}</label>
    <el-select v-model="selectedEmotionId" class="full-field" filterable :placeholder="t('petControl.expression.emptyEmotionPreset')" :disabled="emotionOptions.length === 0">
      <el-option
        v-for="emotion in emotionOptions"
        :key="emotion.id"
        :label="emotionOptionLabel(emotion)"
        :value="emotion.id"
      />
    </el-select>
    <div class="button-row">
      <el-button type="primary" plain :disabled="!avatarReady || !avatarCapabilities?.actions.affect || !selectedEmotionId || operationLoading" @click="$emit('preview-emotion')">{{ t('petControl.expression.playEmotionPreset') }}</el-button>
    </div>

    <label class="field-label">{{ t('petControl.expression.mix') }}</label>
    <el-select v-model="selectedExpressionId" class="full-field" filterable :placeholder="t('petControl.selectPlaceholder')">
      <el-option
        v-for="expression in expressionOptions"
        :key="expression.id"
        :label="expression.label"
        :value="expression.id"
      />
    </el-select>
    <label class="field-label">{{ t('petControl.expression.weight', { value: weightPercent }) }}</label>
    <el-slider v-model="expressionWeight" :min="0" :max="1" :step="0.05" />
    <div class="button-row">
      <el-button type="primary" :disabled="!avatarReady || !avatarCapabilities?.actions.expression || !selectedExpressionId || operationLoading" @click="$emit('preview-expression')">{{ t('petControl.expression.preview') }}</el-button>
    </div>

    <label class="field-label">{{ t('petControl.expression.parameterOverride') }}</label>
    <el-select v-model="selectedParameterId" class="full-field" filterable :placeholder="t('petControl.selectPlaceholder')">
      <el-option
        v-for="parameter in parameterOptions"
        :key="parameter.id"
        :label="parameter.label"
        :value="parameter.id"
      />
    </el-select>
    <label class="field-label">{{ t('petControl.expression.parameterValue', { value: parameterValue.toFixed(2) }) }}</label>
    <el-slider v-model="parameterValue" :min="selectedParameterRange.min" :max="selectedParameterRange.max" :step="selectedParameterStep" />
    <div class="button-row">
      <el-button plain :disabled="!avatarReady || !avatarCapabilities?.actions.parameterPatch || !selectedParameterId || operationLoading" @click="$emit('preview-parameter')">{{ t('petControl.expression.previewParameter') }}</el-button>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ElButton, ElCard, ElOption, ElSelect, ElSlider } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/slider/style/css'
import { t } from '@/i18n'
import type { AvatarCapabilitySnapshot } from '../../../../shared/avatar-command'
import type { PetEmotionPreset, PetModelDefinition } from '../../../../shared/pet-control'

type ModelManifest = NonNullable<PetModelDefinition['manifest']>

const props = defineProps<{
  emotionOptions: PetEmotionPreset[]
  expressionOptions: ModelManifest['expressions']
  parameterOptions: ModelManifest['parameterControls']
  selectedParameter: ModelManifest['parameterControls'][number] | null
  weightPercent: string
  avatarReady: boolean
  avatarCapabilities: AvatarCapabilitySnapshot | null
  operationLoading: boolean
}>()

defineEmits<{
  'preview-emotion': []
  'preview-expression': []
  'preview-parameter': []
}>()

const selectedEmotionId = defineModel<string | null>('selectedEmotionId', { required: true })
const selectedExpressionId = defineModel<string | null>('selectedExpressionId', { required: true })
const expressionWeight = defineModel<number>('expressionWeight', { required: true })
const selectedParameterId = defineModel<string | null>('selectedParameterId', { required: true })
const parameterValue = defineModel<number>('parameterValue', { required: true })

const selectedParameterRange = computed(() => props.selectedParameter
  ? { min: props.selectedParameter.min, max: props.selectedParameter.max }
  : { min: -1, max: 1 })
const selectedParameterStep = computed(() => {
  const range = selectedParameterRange.value.max - selectedParameterRange.value.min
  return range > 10 ? 1 : 0.05
})

const emotionOptionLabel = (emotion: PetEmotionPreset) =>
  t('petControl.expression.emotionOption', { label: emotion.label, motions: emotion.motions.length, expressions: emotion.expressions.length })
</script>
