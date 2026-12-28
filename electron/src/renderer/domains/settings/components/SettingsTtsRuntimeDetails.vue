<template>
  <details v-if="showDetails" class="tts-runtime-details">
    <summary>{{ t('settingsPanel.ttsRuntimeDetails') }}</summary>
    <div class="tts-runtime-panel">
      <div
        v-for="item in metricItems"
        :key="item.label"
        class="tts-runtime-item"
      >
        <span>{{ item.label }}</span>
        <strong>{{ item.value }}</strong>
        <small v-if="item.detail">{{ item.detail }}</small>
      </div>
      <div v-if="runtimeError" class="tts-runtime-error">
        <span>{{ t('settingsPanel.ttsRuntimeError') }}</span>
        <pre>{{ runtimeError }}</pre>
      </div>
    </div>
  </details>
  <el-alert
    v-if="runtimeError"
    class="tts-runtime-alert"
    :title="t('settings.tts.status.error')"
    type="error"
    show-icon
    :closable="false"
  />
</template>

<script setup lang="ts">
import { ElAlert } from 'element-plus'
import { t } from '@/i18n'
import type { TtsRuntimeMetricItem } from '../ttsRuntimePresentation'

defineProps<{
  metricItems: TtsRuntimeMetricItem[]
  showDetails: boolean
  runtimeError: string | null
}>()
</script>

<style scoped>
.tts-runtime-details {
  margin-bottom: 12px;
}

.tts-runtime-details summary {
  width: fit-content;
  cursor: pointer;
  color: var(--yui-muted);
  font-size: 12px;
}

.tts-runtime-panel {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(156px, 1fr));
  gap: 8px;
  margin-top: 8px;
  padding: 10px;
  border: 1px solid var(--yui-border);
  border-radius: 8px;
  background: var(--yui-surface-muted);
}

.tts-runtime-item {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.tts-runtime-item span {
  color: var(--yui-muted);
  font-size: 11px;
  line-height: 1.3;
}

.tts-runtime-item small {
  color: var(--yui-muted);
  font-size: 10px;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.tts-runtime-item strong {
  overflow: hidden;
  color: var(--yui-text);
  font-size: 13px;
  font-weight: 760;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-runtime-error {
  display: grid;
  grid-column: 1 / -1;
  gap: 4px;
  min-width: 0;
  color: var(--yui-muted);
  font-size: 11px;
}

.tts-runtime-error pre {
  max-height: 180px;
  margin: 0;
  overflow: auto;
  color: var(--yui-text);
  font: inherit;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.tts-runtime-alert {
  margin-bottom: 12px;
}

@media (max-width: 520px) {
  .tts-runtime-panel {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 9px 12px;
    padding: 8px;
  }

  .tts-runtime-item strong {
    overflow: visible;
    text-overflow: clip;
  }
}
</style>
