<template>
  <el-card class="panel-card permission-card" shadow="never">
    <template #header>
      <div class="card-head compact">
        <div>
          <strong>{{ t('governance.rememberedRules', { count: permissionRows.length }) }}</strong>
        </div>
        <div class="action-row">
          <el-button size="small" type="danger" :disabled="permissionRows.length === 0" :loading="clearPermissionsRequest.loading" @click="clearAllPermissions">{{ t('governance.clear') }}</el-button>
        </div>
      </div>
    </template>
    <AsyncState :loading="permissionsRequest.loading" :error="permissionsRequest.error" :show-retry="false">
      <el-alert
        v-if="permissionMutationError"
        class="panel-alert"
        :title="permissionMutationError"
        type="error"
        show-icon
        :closable="false"
      />
      <div v-if="permissionRows.length" class="permission-list">
        <article v-for="row in permissionRows" :key="row.key" class="permission-item" :class="row.approved ? 'approved' : 'denied'">
          <div>
            <strong>{{ row.key }}</strong>
            <span>{{ decisionLabel(row.approved ? 'remembered_allow' : 'remembered_deny') }} · {{ t('governance.risk', { value: riskLabel(row.riskLevel) }) }}</span>
            <details v-if="row.capabilityType || row.capabilityKind || row.riskLevel">
              <summary>{{ t('governance.auditDetails') }}</summary>
              <code>{{ [row.capabilityType, row.capabilityKind, row.riskLevel].filter(Boolean).join(' · ') }}</code>
            </details>
          </div>
          <el-button
            type="danger"
            link
            size="small"
            :loading="revokingPermissionKeys.has(row.key)"
            :disabled="revokingPermissionKeys.has(row.key)"
            @click="revokePermissionItem(row.key)"
          >
            {{ t('governance.revoke') }}
          </el-button>
        </article>
      </div>
      <el-empty v-else :description="t('governance.emptyPermissions')" :image-size="60" />
    </AsyncState>
  </el-card>
</template>

<script setup lang="ts">
import { ElAlert, ElButton, ElCard, ElEmpty, ElMessageBox } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/empty/style/css'
import { computed, reactive } from 'vue'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { t } from '@/i18n'
import type { useSystemDomain } from '../composables/useSystemDomain'
import { createGovernancePresentation } from '../governancePresentation'

const props = defineProps<{
  system: Pick<ReturnType<typeof useSystemDomain>,
    'permissions'
    | 'permissionsRequest'
    | 'revokePermissionRequest'
    | 'clearPermissionsRequest'
    | 'revokePermission'
    | 'clearPermissions'>
}>()
const {
  permissions,
  permissionsRequest,
  revokePermissionRequest,
  clearPermissionsRequest,
  revokePermission,
  clearPermissions,
} = props.system
const { decisionLabel, riskLabel } = createGovernancePresentation(t)

const revokingPermissionKeys = reactive(new Set<string>())
const permissionMutationError = computed(() => revokePermissionRequest.error || clearPermissionsRequest.error)

const permissionRows = computed(() => {
  const remembered = permissions.value?.remembered || {}
  const audit = permissions.value?.audit || []
  return Object.entries(remembered).map(([key, approved]) => {
    const latest = [...audit].reverse().find((item) => (item.capability_id || item.tool_name) === key || `${item.tool_name || ''}::${item.remember_scope || 'default'}` === key)
    return {
      key,
      approved,
      capabilityType: latest?.capability_type ?? null,
      capabilityKind: latest?.capability_kind ?? null,
      riskLevel: latest?.risk_level || null,
    }
  })
})

const revokePermissionItem = async (toolName: string) => {
  revokingPermissionKeys.add(toolName)
  try {
    await revokePermission(toolName)
  } finally {
    revokingPermissionKeys.delete(toolName)
  }
}

const clearAllPermissions = async () => {
  if (permissionRows.value.length === 0) return
  try {
    await ElMessageBox.confirm(
      t('governance.confirm.clearPermissionsMessage', { count: permissionRows.value.length }),
      t('governance.confirm.clearPermissionsTitle'),
      {
        confirmButtonText: t('governance.confirm.clearPermissionsConfirm'),
        cancelButtonText: t('governance.common.cancel'),
        type: 'warning',
      },
    )
  } catch {
    return
  }
  await clearPermissions()
}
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

.card-head,
.action-row {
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

.permission-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.panel-alert {
  margin-bottom: 12px;
  border-radius: 14px;
}

.permission-item strong {
  color: var(--yui-text);
}

.permission-item span {
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.5;
}

.permission-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
}

.permission-item {
  justify-content: space-between;
}

.permission-item > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}

.permission-item.approved {
  border-color: rgba(34, 197, 94, 0.24);
  background: var(--yui-success-soft);
}

.permission-item.denied {
  border-color: rgba(239, 68, 68, 0.24);
  background: var(--yui-danger-soft);
}

@media (max-width: 760px) {

  .card-head,
  .action-row {
    align-items: flex-start;
  }

  .card-head,
  .action-row {
    flex-direction: column;
  }
}
</style>
