<template>
  <el-card class="control-card manifest-card" shadow="never">
    <template #header>
      <div class="card-heading">
        <span>{{ t('petControl.manifest.title') }}</span>
        <el-tag size="small" type="info">{{ currentModel?.type.toUpperCase() ?? t('petControl.manifest.modelFallback') }}</el-tag>
      </div>
    </template>
    <div class="model-meta">
      <span>{{ t('petControl.manifest.expressions', { count: currentModel?.manifest?.expressions.length ?? 0 }) }}</span>
      <span>{{ t('petControl.manifest.parameters', { count: currentModel?.manifest?.parameterControls.length ?? 0 }) }}</span>
      <span>{{ t('petControl.manifest.motionGroups', { count: Object.keys(currentModel?.manifest?.motions ?? {}).length }) }}</span>
    </div>
    <el-input
      :model-value="currentModel?.promptContext ?? ''"
      type="textarea"
      :rows="5"
      readonly
      :placeholder="t('petControl.manifest.emptyContext')"
    />
    <div class="button-row">
      <el-button plain :disabled="!currentModel?.promptContext" @click="copyPromptContext">{{ t('petControl.manifest.copy') }}</el-button>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { ElButton, ElCard, ElInput, ElMessage, ElTag } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/tag/style/css'
import { t } from '@/i18n'
import type { PetModelDefinition } from '../../../../shared/pet-control'

const props = defineProps<{
  currentModel: PetModelDefinition | null
}>()

const copyPromptContext = async () => {
  const prompt = props.currentModel?.promptContext
  if (!prompt) return
  await navigator.clipboard.writeText(prompt)
  ElMessage.success(t('petControl.success.promptCopied'))
}
</script>
