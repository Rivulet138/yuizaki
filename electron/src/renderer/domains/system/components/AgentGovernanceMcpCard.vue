<template>
  <el-card class="panel-card mcp-card" shadow="never">
    <template #header>
      <div class="card-head">
        <div>
          <strong>{{ t('governance.mcpTitle') }}</strong>
          <span>{{ t('governance.mcpSummary', { connected: connectedMcpCount, total: mcpRows.length }) }}</span>
        </div>
      </div>
    </template>
    <AsyncState :loading="mcpRequest.loading" :error="mcpRequest.error" :show-retry="false">
      <el-alert
        v-if="mcpMutationError"
        class="panel-alert"
        :title="mcpMutationError"
        type="error"
        show-icon
        :closable="false"
      />
      <div v-if="mcpRows.length" class="mcp-filter-row" role="tablist" :aria-label="t('governance.mcpFilterAria')">
        <button
          v-for="option in mcpFilterOptions"
          :key="option.value"
          type="button"
          class="mcp-filter-button"
          :class="{ active: mcpFilter === option.value }"
          @click="mcpFilter = option.value"
        >
          <span>{{ option.label }}</span>
          <strong>{{ option.count }}</strong>
        </button>
      </div>
      <div v-if="filteredMcpRows.length" class="server-list">
        <article v-for="row in filteredMcpRows" :key="row.name" class="server-card" :class="serverTone(row)">
          <div class="server-main">
            <div class="server-status-dot" :class="row.connected ? 'online' : 'offline'"></div>
            <div class="server-title">
              <strong>{{ row.name }}</strong>
              <span>{{ mcpEndpointLabel(row) }}</span>
            </div>
            <el-tag :type="mcpRowTagType(row)" size="small">{{ mcpRowStatusLabel(row) }}</el-tag>
          </div>
          <div class="server-inventory">
            <el-tag size="small" type="success" :title="formatInventoryNames(row.tools)">{{ t('governance.inventoryTools', { count: row.tools_count }) }}</el-tag>
            <el-tag size="small" type="info" :title="formatInventoryNames(row.resources)">{{ t('governance.inventoryResources', { count: row.resources_count }) }}</el-tag>
            <el-tag size="small" type="warning" :title="formatInventoryNames(row.prompts)">{{ t('governance.inventoryPrompts', { count: row.prompts_count }) }}</el-tag>
            <el-tag v-if="row.enabled && row.inventory_error" size="small" type="danger" :title="row.inventory_error">{{ t('governance.inventoryError') }}</el-tag>
            <el-tag v-else-if="isMcpErrored(row)" size="small" type="danger" :title="mcpReportedError(row)">{{ t('governance.mcpRow.reportedError') }}</el-tag>
          </div>
          <div class="server-meta">
            <span>{{ t('governance.transport', { value: transportLabel(row.transport) }) }}</span>
            <span>{{ t('governance.calls', { count: row.total_calls ?? 0 }) }}</span>
            <span>{{ t('governance.failures', { count: row.total_failures ?? 0 }) }}</span>
            <span>{{ t('governance.pending', { count: row.pending_requests ?? 0 }) }}</span>
            <details v-if="row.env_keys?.length || row.header_keys?.length" class="inline-diagnostic-details">
              <summary>{{ t('governance.viewConnectionConfig') }}</summary>
              <span v-if="row.env_keys?.length">{{ t('governance.envKeys', { names: row.env_keys.join(t('governance.listSeparator')) }) }}</span>
              <span v-if="row.header_keys?.length">{{ t('governance.headerKeys', { names: row.header_keys.join(t('governance.listSeparator')) }) }}</span>
            </details>
          </div>
          <div class="server-footer">
            <el-switch
              :model-value="row.enabled"
              size="small"
              :disabled="togglingMcpNames.has(row.name) || removingMcpNames.has(row.name)"
              @change="(value) => toggleMcpItem(row.name, Boolean(value))"
            />
            <div class="action-row">
              <el-button
                type="primary"
                link
                size="small"
                :loading="refreshingMcpNames.has(row.name)"
                :disabled="refreshingMcpNames.has(row.name) || removingMcpNames.has(row.name)"
                @click="refreshMcpItem(row.name)"
              >
                {{ t('governance.reconnect') }}
              </el-button>
              <el-button
                type="danger"
                link
                size="small"
                :loading="removingMcpNames.has(row.name)"
                :disabled="removingMcpNames.has(row.name)"
                @click="removeMcpItem(row.name)"
              >
                {{ t('governance.delete') }}
              </el-button>
            </div>
          </div>
          <div class="history-strip">
            <div v-for="entry in recentMcpHistory(row.history).slice(0, 3)" :key="`${row.name}-${entry.timestamp}-${entry.event}-${entry.request_id || ''}`" class="history-chip">
              <el-tag size="small" :type="mcpHistoryTagType(entry.status)">{{ mcpHistoryStatusLabel(entry.status) }}</el-tag>
              <span>{{ entry.event }}</span>
              <small>{{ formatMcpTimestamp(entry.timestamp) }}</small>
            </div>
            <span v-if="!row.history.length" class="empty-inline">{{ t('governance.emptyHistory') }}</span>
          </div>
        </article>
      </div>
      <el-empty v-else :description="mcpEmptyDescription" :image-size="72" />
    </AsyncState>
  </el-card>
</template>

<script setup lang="ts">
import { ElAlert, ElButton, ElCard, ElEmpty, ElMessageBox, ElSwitch, ElTag } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/switch/style/css'
import 'element-plus/es/components/tag/style/css'
import { computed, reactive, ref } from 'vue'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { t } from '@/i18n'
import type { useSystemDomain } from '../composables/useSystemDomain'
import { createGovernancePresentation } from '../governancePresentation'
import { isMcpEnabledDisconnected, isMcpErrored, mcpReportedError, type MCPRow } from '../mcpProjections'

const props = defineProps<{
  system: Pick<ReturnType<typeof useSystemDomain>,
    'mcpRequest'
    | 'toggleMcpRequest'
    | 'refreshMcpRequest'
    | 'removeMcpRequest'
    | 'installMcpPresetRequest'
    | 'toggleMcp'
    | 'removeMcp'
    | 'refreshMcp'>
  mcpRows: MCPRow[]
}>()
const {
  mcpRequest,
  toggleMcpRequest,
  refreshMcpRequest,
  removeMcpRequest,
  installMcpPresetRequest,
  toggleMcp,
  removeMcp,
  refreshMcp,
} = props.system
const {
  recentMcpHistory,
  formatMcpTimestamp,
  mcpHistoryTagType,
  mcpHistoryStatusLabel,
  formatInventoryNames,
  transportLabel,
  serverTone,
  mcpRowTagType,
  mcpRowStatusLabel,
  mcpEndpointLabel,
} = createGovernancePresentation(t)

type MCPFilter = 'all' | 'connected' | 'disconnected' | 'error' | 'disabled'

interface MCPFilterOption {
  value: MCPFilter
  label: string
  count: number
}

const removingMcpNames = reactive(new Set<string>())
const togglingMcpNames = reactive(new Set<string>())
const refreshingMcpNames = reactive(new Set<string>())
const mcpFilter = ref<MCPFilter>('all')
const mcpMutationError = computed(() => toggleMcpRequest.error || refreshMcpRequest.error || removeMcpRequest.error || installMcpPresetRequest.error)
const connectedMcpCount = computed(() => props.mcpRows.filter((row) => row.connected).length)
const disabledMcpCount = computed(() => props.mcpRows.filter((row) => !row.enabled).length)
const mcpFilterOptions = computed<MCPFilterOption[]>(() => [
  { value: 'all', label: t('governance.filter.all'), count: props.mcpRows.length },
  { value: 'connected', label: t('governance.filter.connected'), count: connectedMcpCount.value },
  { value: 'disconnected', label: t('governance.mcpRow.offline'), count: props.mcpRows.filter(isMcpEnabledDisconnected).length },
  { value: 'error', label: t('governance.mcpRow.reportedError'), count: props.mcpRows.filter(isMcpErrored).length },
  { value: 'disabled', label: t('governance.filter.disabled'), count: disabledMcpCount.value },
])
const filteredMcpRows = computed(() => props.mcpRows.filter((row) => {
  if (mcpFilter.value === 'connected') return row.connected
  if (mcpFilter.value === 'disconnected') return isMcpEnabledDisconnected(row)
  if (mcpFilter.value === 'error') return isMcpErrored(row)
  if (mcpFilter.value === 'disabled') return !row.enabled
  return true
}))
const mcpEmptyDescription = computed(() => {
  if (!props.mcpRows.length) return t('governance.emptyMcpServers')
  const selected = mcpFilterOptions.value.find((item) => item.value === mcpFilter.value)
  return t('governance.emptyMcpFiltered', { filter: selected?.label || t('governance.current') })
})

const removeMcpItem = async (serverName: string) => {
  try {
    await ElMessageBox.confirm(
      t('governance.confirm.removeMcpMessage', { name: serverName }),
      t('governance.confirm.removeMcpTitle'),
      {
        confirmButtonText: t('governance.confirm.removeMcpConfirm'),
        cancelButtonText: t('governance.common.cancel'),
        type: 'warning',
      },
    )
  } catch {
    return
  }

  removingMcpNames.add(serverName)
  try {
    await removeMcp(serverName)
  } finally {
    removingMcpNames.delete(serverName)
  }
}

const refreshMcpItem = async (serverName: string) => {
  refreshingMcpNames.add(serverName)
  try {
    await refreshMcp(serverName)
  } finally {
    refreshingMcpNames.delete(serverName)
  }
}

const toggleMcpItem = async (serverName: string, enabled: boolean) => {
  togglingMcpNames.add(serverName)
  try {
    await toggleMcp(serverName, enabled)
  } finally {
    togglingMcpNames.delete(serverName)
  }
}
</script>

<style scoped>
.panel-card,
.server-card {
  border: 1px solid var(--yui-border);
  background: var(--yui-surface);
  box-shadow: var(--yui-shadow-card);
}

.panel-card {
  border-radius: var(--yui-radius-card);
}

.inline-diagnostic-details {
  color: var(--yui-muted);
  font-size: 12px;
}

.inline-diagnostic-details summary {
  cursor: pointer;
  color: var(--yui-muted);
}

.inline-diagnostic-details summary:hover {
  color: var(--yui-text);
}

.inline-diagnostic-details > span,
.inline-diagnostic-details > code {
  display: inline-block;
  margin: 4px 10px 0 0;
}

.inline-diagnostic-details > code {
  max-width: 100%;
  overflow-wrap: anywhere;
  color: var(--yui-muted);
}

.card-head,
.action-row,
.server-main,
.server-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.card-head > div:first-child,
.server-title {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.server-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.panel-alert {
  margin-bottom: 12px;
  border-radius: 14px;
}

.mcp-filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.mcp-filter-button {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--yui-border);
  border-radius: 999px;
  background: var(--yui-surface-muted);
  color: var(--yui-text);
  cursor: pointer;
  padding: 6px 10px;
  transition: border-color 0.18s ease, background 0.18s ease;
}

.mcp-filter-button:hover,
.mcp-filter-button:focus-visible,
.mcp-filter-button.active {
  border-color: var(--yui-border-strong);
  background: var(--yui-surface-raised);
  outline: none;
}

.mcp-filter-button span {
  color: var(--yui-muted);
  font-size: 12px;
  font-weight: 700;
}

.mcp-filter-button strong {
  color: var(--yui-text);
  font-size: 12px;
}

.server-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: 18px;
}

.server-card.healthy { border-color: rgba(34, 197, 94, 0.28); }
.server-card.broken { border-color: rgba(239, 68, 68, 0.28); background: rgba(254, 242, 242, 0.76); }
.server-card.muted { opacity: 0.78; }

.server-status-dot {
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
  border-radius: 999px;
  background: #ef4444;
  box-shadow: 0 0 0 6px rgba(239, 68, 68, 0.12);
}

.server-status-dot.online {
  background: #22c55e;
  box-shadow: 0 0 0 6px rgba(34, 197, 94, 0.12);
}

.server-title {
  flex: 1;
}

.server-title strong {
  color: var(--yui-text);
}

.server-title span,
.server-meta,
.empty-inline {
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.5;
}

.server-inventory,
.server-meta,
.history-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.server-meta {
  padding: 10px;
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
}

.history-chip {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
}

.history-chip span,
.history-chip small {
  color: var(--yui-muted);
  font-size: 12px;
}

@media (max-width: 760px) {

  .card-head,
  .server-main,
  .server-footer,
  .action-row {
    align-items: flex-start;
  }

  .card-head,
  .server-main,
  .server-footer,
  .action-row {
    flex-direction: column;
  }
}
</style>
