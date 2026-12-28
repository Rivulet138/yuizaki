<template>
  <PanelShell :title="t('pluginPanel.title')" tone="companion">
    <div class="plugin-console">
      <section class="plugin-toolbar" :aria-label="t('pluginPanel.actionsAria')">
        <div class="toolbar-actions">
          <el-button plain :disabled="problemPluginCount === 0 && loadFailures.length === 0" @click="showProblemPlugins">{{ t('pluginPanel.filterProblems') }}</el-button>
          <el-button type="primary" :loading="pluginsRequest.loading" @click="loadPlugins">{{ t('pluginPanel.refresh') }}</el-button>
        </div>
      </section>

      <section class="plugin-layout">
        <PluginListCard
          v-model:search-query="searchQuery"
          v-model:status-filter="statusFilter"
          v-model:category-filter="categoryFilter"
          :plugin-rows="pluginRows"
          :audit-logs="auditLogs"
          :selected-plugin-id="selectedPlugin?.id"
          :blocked-or-error-count="blockedOrErrorCount"
          :loading="pluginsRequest.loading"
          :error="pluginsRequest.error"
          @select-plugin="selectPlugin"
        />
        <PluginDetailCard :selected-plugin="selectedPlugin" :selected-plugin-state="selectedPluginState" />
      </section>

      <section class="lower-grid">
        <PluginExecutionsCard
          :selected-plugin="selectedPlugin"
          :selected-plugin-state="selectedPluginState"
          :cancelling-invocation-ids="cancellingInvocationIds"
          :cancellation-states="cancellationStates"
          @cancel="handleCancel"
        />

        <el-card class="panel-card" shadow="never">
          <template #header>
            <div class="card-head compact">
              <strong>{{ t('pluginPanel.compositionTitle') }}</strong>
              <el-tag type="info">{{ t('pluginPanel.categoryCount', { count: contributionSummaries.length }) }}</el-tag>
            </div>
          </template>
          <div v-if="contributionSummaries.length" class="contribution-list">
            <div v-for="item in contributionSummaries" :key="item.category" class="contribution-item">
              <span>{{ contributionLabel(item.category) }}</span>
              <strong>{{ item.count }}</strong>
              <small>{{ item.items.slice(0, 4).join(' / ') || t('pluginPanel.noEntries') }}</small>
            </div>
          </div>
          <el-empty v-else :description="t('pluginPanel.emptyComposition')" :image-size="56" />
        </el-card>
      </section>

      <PluginAuditSection :load-failures="loadFailures" :audit-logs="auditLogs" />
    </div>
  </PanelShell>
</template>

<script setup lang="ts">
import { ElButton, ElCard, ElEmpty, ElMessage, ElTag } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/tag/style/css'
import { computed, onMounted, ref } from 'vue'
import { t } from '@/i18n'
import PanelShell from '@/shared/components/panel/PanelShell.vue'
import type { PluginContributionCategory } from '../../../../shared/plugin'
import PluginAuditSection from '../components/PluginAuditSection.vue'
import PluginDetailCard from '../components/PluginDetailCard.vue'
import PluginExecutionsCard from '../components/PluginExecutionsCard.vue'
import PluginListCard from '../components/PluginListCard.vue'
import { usePluginDomain } from '../composables/usePluginDomain'
import type { CategoryFilter, StatusFilter } from '../pluginPresentation'

const {
  payload,
  pluginsRequest,
  cancellationErrors,
  pluginRows,
  loadFailures,
  auditLogs,
  selectedPlugin,
  selectedPluginId,
  selectedPluginState,
  blockedOrErrorCount,
  cancellingInvocationIds,
  cancellationStates,
  loadPlugins,
  cancelExecution
} = usePluginDomain()

const searchQuery = ref('')
const statusFilter = ref<StatusFilter>('all')
const categoryFilter = ref<CategoryFilter>('all')

const contributionLabel = (category: PluginContributionCategory) => {
  const labels: Record<PluginContributionCategory, string> = {
    ui: t('pluginPanel.contributionUi'),
    capability: t('pluginPanel.contributionCapability'),
    event: t('pluginPanel.contributionEvent'),
    policy: t('pluginPanel.contributionPolicy'),
  }
  return labels[category]
}

const contributionSummaries = computed(() =>
  (payload.value?.contributionSummary ?? []).filter((item) => item.category !== 'ui'),
)
const problemPluginCount = computed(() => pluginRows.value.filter((plugin) => plugin.status === 'degraded' || plugin.status === 'blocked' || plugin.status === 'error').length)

const selectPlugin = (pluginId: string) => {
  selectedPluginId.value = pluginId
}

const showProblemPlugins = () => {
  statusFilter.value = 'problem'
  categoryFilter.value = 'all'
  searchQuery.value = ''
}

const handleCancel = async (pluginId: string, routeId: string, invocationId: string) => {
  const cancelled = await cancelExecution(pluginId, routeId, invocationId)
  if (cancelled) {
    ElMessage.success(t('pluginPanel.cancelSent'))
  } else {
    ElMessage.error(cancellationErrors.value[invocationId] || t('pluginPanel.cancelFailed'))
  }
}

onMounted(() => {
  void loadPlugins()
})
</script>

<style scoped>
.plugin-console {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.plugin-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface);
  padding: 14px 16px;
  box-shadow: var(--yui-shadow-card);
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

:deep(.panel-card) {
  border: 1px solid var(--yui-border);
  background: var(--yui-surface);
  box-shadow: var(--yui-shadow-card);
  border-radius: var(--yui-radius-card);
}

.plugin-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(360px, 0.85fr);
  gap: 16px;
  align-items: start;
}

:deep(.card-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

:deep(.card-head > div) {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

:deep(.card-head.compact) {
  flex-direction: row;
}

.lower-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(320px, 0.75fr);
  gap: 16px;
}

.audit-grid {
  grid-template-columns: minmax(340px, 0.85fr) minmax(0, 1.15fr);
}

.contribution-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}

.contribution-item {
  padding: 13px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
  display: flex;
  min-height: 104px;
  flex-direction: column;
  justify-content: space-between;
}

.contribution-item small {
  display: block;
  color: var(--yui-muted);
  font-size: 12px;
}

.contribution-item span {
  color: var(--yui-muted);
  font-size: 13px;
  font-weight: 700;
}

.contribution-item strong {
  color: var(--yui-text);
  font-size: 24px;
}

@media (max-width: 1180px) {
  .plugin-layout,
  .lower-grid,
  .audit-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 760px) {
  .plugin-toolbar {
    grid-template-columns: 1fr;
    align-items: flex-start;
    flex-direction: column;
  }

  .toolbar-actions {
    align-items: flex-start;
  }
}
</style>
