<template>
  <section class="svc-conversion" :aria-label="t('settings.svc.conversion')">
    <el-upload drag action="#" :auto-upload="false" :show-file-list="false" accept="audio/*" :on-change="handleFileChange">
      <el-icon class="upload-icon"><UploadFilled /></el-icon>
      <div class="el-upload__text">{{ t('svcPanel.dropAudio') }}</div>
    </el-upload>

    <div class="execution-area">
      <span v-if="selectedFile">{{ selectedFile.name }}</span>
      <el-button type="primary" :loading="isConverting" :disabled="!canStartConversion" @click="startConversion">
        {{ isConverting ? t('svcPanel.converting') : t('svcPanel.startConversion') }}
      </el-button>
      <el-alert v-if="conversionError" :title="conversionError" type="error" show-icon :closable="false" />
      <el-alert v-if="resultAudioUrl" :title="`${t('svcPanel.conversionComplete')} · ${conversionContext?.fileName}`" type="success" show-icon :closable="false" />
      <small v-if="conversionContext" class="conversion-context">
        {{ conversionContext.fileName }} · {{ conversionContext.config.provider }} ·
        {{ conversionContext.config.base_url }} · speaker={{ conversionContext.config.speaker_id }} ·
        pitch={{ conversionContext.config.pitch }} · {{ conversionContext.startedAt }} · {{ conversionContext.requestId }}
      </small>
      <audio v-if="resultAudioUrl" :src="resultAudioUrl" controls class="audio-player"></audio>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ElAlert, ElIcon } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/icon/style/css'
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import { computed, onUnmounted, ref } from 'vue'
import { UploadFilled } from '@element-plus/icons-vue'
import { ElUpload, type UploadFile } from 'element-plus'
import 'element-plus/es/components/upload/style/css'
import { t } from '@/i18n'
import type { SettingsResponse } from '@/api/clients/settings-client'
import { useSvcPanelActions, type SvcConversionContext } from '../composables/useSvcPanelActions'

const props = defineProps<{
  config: SettingsResponse['svc']
  beforeAction: () => boolean | Promise<boolean>
  endpointError: string
}>()
const selectedFile = ref<File | null>(null)
const isConverting = ref(false)
const resultAudioUrl = ref('')
const conversionError = ref('')
const conversionContext = ref<SvcConversionContext | null>(null)
let unmounted = false
const svcReadinessMessage = computed(() => {
  if (props.config.provider === 'disabled') return t('svcPanel.enableSvcFirst')
  if (!props.config.base_url.trim()) return t('svcPanel.configureEndpointFirst')
  return props.endpointError
})
const canStartConversion = computed(() => Boolean(selectedFile.value && !svcReadinessMessage.value && !isConverting.value))

const { startConversion } = useSvcPanelActions({
  state: {
    selectedFile,
    isConverting,
    resultAudioUrl,
    conversionError,
    conversionContext,
  },
  getConfig: () => props.config,
  getReadinessMessage: () => svcReadinessMessage.value,
  beforeAction: props.beforeAction,
  isUnmounted: () => unmounted,
})

const handleFileChange = (uploadFile: UploadFile) => {
  selectedFile.value = uploadFile.raw ?? null
  // An in-flight result keeps its own file/config label when another file is selected.
  if (!isConverting.value) {
    resultAudioUrl.value = ''
    conversionError.value = ''
    conversionContext.value = null
  }
}

onUnmounted(() => {
  unmounted = true
})
</script>

<style scoped>
.svc-conversion { margin-top: 16px; }

.upload-icon {
  margin-bottom: 8px;
  color: var(--el-color-primary);
  font-size: 42px;
}

:deep(.el-upload-dragger) {
  border-color: var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
}

:deep(.el-upload-dragger:hover) {
  border-color: var(--yui-accent);
  background: var(--yui-accent-soft);
}

.execution-area {
  margin-top: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.execution-area > :deep(.el-button) { align-self: flex-start; }

.conversion-context { overflow-wrap: anywhere; color: var(--yui-text-muted); }

.audio-player {
  width: 100%;
}
</style>
