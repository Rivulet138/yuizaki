<template>
  <div class="tts-feedback">
    <details v-if="diagnostic || metrics.length">
      <summary>{{ t('settingsPanel.ttsRuntimeDetails') }}</summary>
      <div class="tts-runtime-panel">
        <dl v-if="metrics.length" class="tts-metrics">
          <div v-for="metric in metrics" :key="metric.label">
            <dt>{{ metric.label }}</dt>
            <dd>{{ metric.value }}</dd>
            <dd v-if="metric.detail" class="tts-metric-detail">{{ metric.detail }}</dd>
          </div>
        </dl>
        <div v-if="diagnostic" class="tts-diagnostic">
          <span>{{ t('settings.tts.diagnosticTitle') }}</span>
          <pre>{{ diagnostic }}</pre>
        </div>
      </div>
    </details>
    <el-alert
      v-if="label !== t('settings.tts.status.ready')"
      :title="label"
      :type="tone === 'danger' ? 'error' : tone === 'success' || tone === 'warning' ? tone : 'info'"
      show-icon
      :closable="false"
    />
  </div>
</template>

<script setup lang="ts">
import { ElAlert } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import { t } from '@/i18n'
import type { TtsRuntimeMetric } from '../ttsRuntimePresentation'

defineProps<{
  label: string
  tone: string
  diagnostic: string
  metrics: TtsRuntimeMetric[]
}>()
</script>

<style scoped>
.tts-feedback {
  margin-top: 12px;
  color: var(--yui-muted);
  font-size: 13px;
}

.tts-feedback details { margin-block-end: 12px; }

.tts-feedback summary {
  width: fit-content;
  padding-block: 5px;
  cursor: pointer;
}

.tts-runtime-panel {
  margin-block-start: 4px;
  padding: 12px;
  border: 1px solid var(--yui-border);
  border-radius: 8px;
  background: var(--yui-surface-muted);
}

.tts-diagnostic pre {
  max-height: 240px;
  margin: 0;
  padding-block-start: 6px;
  overflow: auto;
  color: var(--yui-text);
  font-size: 12px;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.tts-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 176px), 1fr));
  gap: 10px 16px;
  margin: 0;
}

.tts-metrics dt { font-size: 12px; }
.tts-metrics dd {
  margin: 2px 0 0;
  color: var(--yui-text);
  font-weight: 600;
}

.tts-metrics .tts-metric-detail { color: var(--yui-muted); font-size: 12px; font-weight: 400; }
.tts-metrics + .tts-diagnostic { margin-block-start: 12px; }
</style>
