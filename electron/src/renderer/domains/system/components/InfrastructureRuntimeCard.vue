<template>
  <el-card class="panel-card runtime-card" shadow="never">
    <template #header>
      <div class="card-head">
        <div>
          <strong>{{ t('infrastructure.runtime') }}</strong>
        </div>
        <div class="action-row">
          <el-button plain size="small" :loading="runtimeLoading" :disabled="!runtimeAvailable" @click="loadRuntimeSnapshot">{{ t('infrastructure.refreshSample') }}</el-button>
          <el-button type="primary" plain size="small" :loading="runtimeClearing" :disabled="!runtimeAvailable" @click="clearRuntimeCache">{{ t('infrastructure.clearCache') }}</el-button>
        </div>
      </div>
    </template>
    <el-alert v-if="runtimeError" class="runtime-alert" :title="runtimeError" type="error" show-icon :closable="false" />
    <div v-if="runtimeSnapshot" class="runtime-overview">
      <div><span>{{ t('infrastructure.privateMemory') }}</span><strong>{{ formatBytes(runtimeSnapshot.totalPrivateKb * 1024) }}</strong></div>
      <div><span>{{ t('infrastructure.httpCache') }}</span><strong>{{ formatBytes(runtimeSnapshot.cacheBytes) }}</strong></div>
      <div><span>{{ t('infrastructure.processCount') }}</span><strong>{{ runtimeSnapshot.processes.length }}</strong></div>
    </div>
    <details v-if="runtimeSnapshot?.processes.length" class="runtime-process-details">
      <summary>{{ t('infrastructure.viewProcesses') }}</summary>
      <div class="runtime-processes">
        <article v-for="item in runtimeProcesses" :key="`${item.pid}-${item.type}`">
          <div><strong>{{ runtimeProcessLabel(item.type) }}</strong><span>{{ t('infrastructure.process', { pid: item.pid }) }}</span></div>
          <span>{{ formatBytes(item.privateKb * 1024) }}</span>
        </article>
      </div>
    </details>
    <el-empty v-else-if="!runtimeAvailable" :description="t('infrastructure.browserNoProcesses')" :image-size="56" />
    <el-empty v-else-if="!runtimeLoading" :description="t('infrastructure.waitingRuntime')" :image-size="56" />
  </el-card>
</template>

<script setup lang="ts">
import { ElAlert, ElButton, ElCard, ElEmpty } from 'element-plus'
import { t } from '@/i18n'
import type { useInfrastructureRuntimeResources } from '../composables/useInfrastructureRuntimeResources'

const props = defineProps<{
  runtime: ReturnType<typeof useInfrastructureRuntimeResources>
}>()

const {
  runtimeSnapshot,
  runtimeLoading,
  runtimeClearing,
  runtimeError,
  runtimeAvailable,
  runtimeProcesses,
  formatBytes,
  runtimeProcessLabel,
  loadRuntimeSnapshot,
  clearRuntimeCache,
} = props.runtime
</script>

<style scoped>
.runtime-processes {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.runtime-alert {
  margin-top: 10px;
}

.runtime-overview {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
}

.runtime-overview > div,
.runtime-processes article {
  min-width: 0;
  border: 1px solid var(--yui-border);
  border-radius: 8px;
  background: var(--yui-surface-muted);
  padding: 10px;
}

.runtime-overview span,
.runtime-processes span {
  color: var(--yui-muted);
  font-size: 11px;
}

.runtime-overview strong {
  display: block;
  margin-top: 4px;
  color: var(--yui-text);
  font-size: 17px;
}

.runtime-processes {
  margin-top: 10px;
}

.runtime-process-details {
  margin-top: 10px;
  color: var(--yui-muted);
  font-size: 12px;
}

.runtime-process-details summary {
  cursor: pointer;
}

.runtime-processes article {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.runtime-processes article > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.runtime-processes strong {
  color: var(--yui-text);
  font-size: 12px;
}

@media (max-width: 760px) {
  .runtime-overview {
    grid-template-columns: 1fr;
  }
}
</style>
