<template>
  <details class="logs-disclosure" @toggle="emit('toggle', $event)">
    <summary>{{ t('infrastructure.logsDisclosure') }}</summary>
    <el-card class="panel-card logs-card" shadow="never">
      <template #header>
        <div class="card-head">
          <div>
            <strong>{{ t('infrastructure.logs') }}</strong>
          </div>
          <el-button plain :loading="logsRequest.loading" @click="emit('refresh')">{{ t('infrastructure.refreshLogs') }}</el-button>
        </div>
      </template>
      <AsyncState :loading="logsRequest.loading" :error="logsRequest.error" :show-retry="false">
        <div class="log-grid">
          <article v-for="channel in logChannels" :key="channel.key" class="log-panel" :class="channel.tone">
            <div class="log-head">
              <div>
                <strong>{{ channel.label }}</strong>
              </div>
              <el-tag size="small" :type="channel.content ? 'success' : 'info'">{{ channel.content ? t('infrastructure.hasLogs') : t('infrastructure.none') }}</el-tag>
            </div>
            <pre>{{ channel.content || t('infrastructure.noLogOutput') }}</pre>
          </article>
        </div>
      </AsyncState>
    </el-card>
  </details>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ElButton, ElCard, ElTag } from 'element-plus'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { t } from '@/i18n'
import type { useSystemDomain } from '../composables/useSystemDomain'

const props = defineProps<{
  domain: Pick<ReturnType<typeof useSystemDomain>, 'logs' | 'logsRequest'>
}>()

const emit = defineEmits<{
  refresh: []
  toggle: [event: Event]
}>()

const { logs, logsRequest } = props.domain

const logChannels = computed(() => [
  {
    key: 'renderer',
    label: t('infrastructure.rendererLogs'),
    content: logs.value?.renderer ?? '',
    tone: 'green',
  },
  {
    key: 'python',
    label: t('infrastructure.pythonLogs'),
    content: logs.value?.python ?? '',
    tone: 'blue',
  },
  {
    key: 'electron',
    label: t('infrastructure.electronLogs'),
    content: logs.value?.electron ?? '',
    tone: 'amber',
  },
])
</script>

<style scoped>
.logs-disclosure {
  display: grid;
  gap: 10px;
}

.logs-disclosure > summary {
  width: fit-content;
  cursor: pointer;
  color: var(--yui-muted);
  font-size: 13px;
  font-weight: 700;
}

.logs-disclosure[open] > summary {
  color: var(--yui-text);
}

.log-grid {
  display: grid;
  gap: 14px;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.log-panel {
  overflow: hidden;
  border: 1px solid rgba(15, 23, 42, 0.16);
  border-radius: 18px;
  background: #0f172a;
}

.log-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.18);
  color: #e2e8f0;
}

.log-head > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}


.log-panel pre {
  min-height: 260px;
  max-height: 360px;
  margin: 0;
  overflow: auto;
  padding: 14px;
  color: #86efac;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
}

.log-panel.blue pre { color: #93c5fd; }
.log-panel.amber pre { color: #fde68a; }

@media (max-width: 1180px) {
  .log-grid {
    grid-template-columns: 1fr;
  }
}
</style>
