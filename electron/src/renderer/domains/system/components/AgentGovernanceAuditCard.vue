<template>
  <el-card class="panel-card audit-card" shadow="never">
    <template #header>
      <div class="card-head compact">
        <div>
          <strong>{{ t('governance.auditEventCount', { count: permissionAuditRows.length }) }}</strong>
        </div>
        <el-tag :type="permissionAuditRows.length ? 'warning' : 'success'">{{ permissionAuditRows.length ? t('governance.traceable') : t('governance.noEvents') }}</el-tag>
      </div>
    </template>
    <AsyncState :loading="permissionsRequest.loading" :error="permissionsRequest.error" :show-retry="false">
      <div v-if="permissionAuditRows.length" class="audit-timeline">
        <article v-for="item in permissionAuditRows.slice(0, 8)" :key="`${item.timestamp}-${item.capability_id || item.tool_name || item.decision}`" class="audit-item">
          <div class="audit-dot"></div>
          <div>
            <strong>{{ permissionAuditTitle(item) }}</strong>
            <span>{{ formatMcpTimestamp(item.timestamp) }} · {{ decisionLabel(item.decision) }} · {{ t('governance.risk', { value: riskLabel(item.risk_level) }) }}</span>
            <details>
              <summary>{{ t('governance.auditDetails') }}</summary>
              <code>{{ item.decision }} · {{ item.risk_level || '—' }}</code>
            </details>
          </div>
        </article>
      </div>
      <el-empty v-else :description="t('governance.emptyAudit')" :image-size="60" />
    </AsyncState>
  </el-card>
</template>

<script setup lang="ts">
import { ElCard, ElEmpty, ElTag } from 'element-plus'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/tag/style/css'
import { computed } from 'vue'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { t } from '@/i18n'
import type { useSystemDomain } from '../composables/useSystemDomain'
import { createGovernancePresentation } from '../governancePresentation'

const props = defineProps<{
  system: Pick<ReturnType<typeof useSystemDomain>,
    'permissions'
    | 'permissionsRequest'>
}>()
const {
  permissions,
  permissionsRequest,
} = props.system
const { formatMcpTimestamp, riskLabel, decisionLabel, permissionAuditTitle } = createGovernancePresentation(t)

const permissionAuditRows = computed(() => [...(permissions.value?.audit || [])].reverse())
</script>

<style scoped>
.panel-card {
  border: 1px solid var(--yui-border);
  background: var(--yui-surface);
  box-shadow: var(--yui-shadow-card);
}

.panel-card {
  border-radius: var(--yui-radius-card);
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.card-head > div:first-child {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.card-head.compact {
  align-items: flex-start;
}

.audit-timeline {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.audit-item strong {
  color: var(--yui-text);
}

.audit-item span {
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.5;
}

.audit-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
}

.audit-item > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}

.audit-item {
  align-items: flex-start;
}

.audit-dot {
  width: 10px;
  height: 10px;
  margin-top: 4px;
  border-radius: 999px;
  background: #f59e0b;
  box-shadow: 0 0 0 6px rgba(245, 158, 11, 0.12);
}

@media (max-width: 760px) {

  .card-head {
    align-items: flex-start;
  }

  .card-head {
    flex-direction: column;
  }
}
</style>
