<template>
  <el-card class="panel-card plugin-list-card" shadow="never">
    <template #header>
      <div class="card-head">
        <div>
          <strong>{{ t('pluginPanel.count', { filtered: filteredPluginRows.length, total: pluginRows.length }) }}</strong>
        </div>
        <el-tag :type="blockedOrErrorCount > 0 ? 'danger' : 'success'">{{ blockedOrErrorCount > 0 ? t('pluginPanel.hasProblems') : t('pluginPanel.noProblems') }}</el-tag>
      </div>
    </template>

    <div class="filter-bar">
      <el-input v-model="searchQuery" clearable :placeholder="t('pluginPanel.searchPlaceholder')" />
      <el-select v-model="statusFilter" class="filter-select" :placeholder="t('pluginPanel.statusPlaceholder')">
        <el-option :label="t('pluginPanel.statusAll')" value="all" />
        <el-option :label="t('pluginPanel.statusProblem')" value="problem" />
        <el-option :label="t('pluginPanel.statusLoaded')" value="loaded" />
        <el-option :label="t('pluginPanel.statusDegraded')" value="degraded" />
        <el-option :label="t('pluginPanel.statusBlocked')" value="blocked" />
        <el-option :label="t('pluginPanel.statusError')" value="error" />
      </el-select>
      <el-select v-model="categoryFilter" class="filter-select" :placeholder="t('pluginPanel.categoryPlaceholder')">
        <el-option :label="t('pluginPanel.categoryAll')" value="all" />
        <el-option :label="t('pluginPanel.contributionCapability')" value="capability" />
        <el-option :label="t('pluginPanel.contributionEvent')" value="event" />
        <el-option :label="t('pluginPanel.contributionPolicy')" value="policy" />
      </el-select>
    </div>

    <AsyncState
      :loading="loading"
      :error="error"
      :empty="pluginRows.length === 0"
      :empty-text="t('pluginPanel.emptySkills')"
      :show-retry="false"
    >
      <div v-if="filteredPluginRows.length" class="plugin-grid">
        <button
          v-for="plugin in filteredPluginRows"
          :key="plugin.id"
          class="plugin-card"
          :class="[{ active: plugin.id === selectedPluginId }, plugin.status]"
          type="button"
          @click="emit('select-plugin', plugin.id)"
        >
          <div class="plugin-card-head">
            <div class="plugin-avatar">{{ plugin.name.slice(0, 1).toUpperCase() }}</div>
            <div>
              <strong>{{ plugin.name }}</strong>
            </div>
          </div>
          <p>{{ pluginSkillSummary(plugin) }}</p>
          <div class="plugin-card-meta">
            <el-tag size="small" :type="statusTagType(plugin.status)">{{ statusLabel(plugin.status) }}</el-tag>
            <span>{{ t('pluginPanel.statEntries', { count: plugin.routeCount }) }}</span>
            <span>{{ t('pluginPanel.statCapabilities', { count: plugin.toolCount }) }}</span>
            <span v-if="plugin.petEvents?.length">{{ t('pluginPanel.statTriggers', { count: plugin.petEvents.length }) }}</span>
            <span>{{ t('pluginPanel.statExecutions', { count: plugin.activeCount }) }}</span>
          </div>
        </button>
      </div>
      <el-empty v-else :description="t('pluginPanel.emptyFiltered')" :image-size="72" />
    </AsyncState>
  </el-card>
</template>

<script setup lang="ts">
import { ElCard, ElEmpty, ElInput, ElOption, ElSelect, ElTag } from 'element-plus'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/tag/style/css'
import { computed } from 'vue'
import { t } from '@/i18n'
import { describePetEvent } from '@/i18n/petEventText'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { getDesktopPetEventDefinition } from '../../../../shared/plugin'
import type { PluginAuditRecord } from '../../../../shared/plugin'
import type { usePluginDomain } from '../composables/usePluginDomain'
import { pluginPermissionCount, pluginSkillSummary, statusLabel, statusTagType } from '../pluginPresentation'
import type { CategoryFilter, StatusFilter } from '../pluginPresentation'

type PluginRow = ReturnType<typeof usePluginDomain>['pluginRows']['value'][number]

const props = defineProps<{
  pluginRows: PluginRow[]
  auditLogs: PluginAuditRecord[]
  selectedPluginId?: string
  blockedOrErrorCount: number
  loading: boolean
  error: string | null
}>()

const searchQuery = defineModel<string>('searchQuery', { required: true })
const statusFilter = defineModel<StatusFilter>('statusFilter', { required: true })
const categoryFilter = defineModel<CategoryFilter>('categoryFilter', { required: true })

const emit = defineEmits<{
  'select-plugin': [pluginId: string]
}>()

const pluginHasEventContribution = (pluginId: string) =>
  props.auditLogs.some((item) => item.pluginId === pluginId && item.routeId === 'proactive_dispatch')

const pluginMatchesCategory = (plugin: PluginRow) => {
  if (categoryFilter.value === 'all') return true
  if (categoryFilter.value === 'capability') return (plugin.toolCapabilities?.length ?? 0) + (plugin.modelProviders?.length ?? 0) > 0
  if (categoryFilter.value === 'event') return (plugin.petEvents?.length ?? 0) > 0 || pluginHasEventContribution(plugin.id)
  return pluginPermissionCount(plugin) > 0
}

const filteredPluginRows = computed(() => {
  const keyword = searchQuery.value.trim().toLowerCase()
  return props.pluginRows.filter((plugin) => {
    if (statusFilter.value === 'problem') {
      if (!plugin.status || plugin.status === 'loaded') return false
    } else if (statusFilter.value !== 'all' && plugin.status !== statusFilter.value) {
      return false
    }
    if (!pluginMatchesCategory(plugin)) return false
    if (!keyword) return true

    const searchable = [
      plugin.name,
      plugin.id,
      ...(plugin.routes ?? []).map((item) => item.id),
      ...(plugin.toolCapabilities ?? []).map((item) => item.id),
      ...(plugin.toolCapabilities ?? []).map((item) => item.name),
      ...(plugin.toolCapabilities ?? []).map((item) => item.desc),
      ...(plugin.modelProviders ?? []).map((item) => item.id),
      ...(plugin.modelProviders ?? []).map((item) => item.name),
      ...(plugin.petEvents ?? []).map((item) => item.event),
      ...(plugin.petEvents ?? []).map((item) => item.routeId ?? ''),
      ...(plugin.petEvents ?? []).map((item) => item.description ?? ''),
      ...(plugin.petEvents ?? []).flatMap((item) => {
        const definition = describePetEvent(getDesktopPetEventDefinition(item.event))
        return [definition.label, definition.trigger, definition.payloadHint]
      }),
      ...(plugin.permissions.agentBridge ? ['agentBridge'] : []),
      ...(plugin.permissions.allowedHosts ?? []),
      ...(plugin.permissions.allowedPaths ?? []),
      ...(plugin.permissions.allowedCommands ?? []),
      plugin.lastError,
    ].join(' ').toLowerCase()
    return searchable.includes(keyword)
  })
})
</script>

<style scoped>
.filter-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 140px 140px;
  gap: 10px;
  margin-bottom: 14px;
}

.filter-select {
  width: 100%;
}

.plugin-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 12px;
  max-height: 520px;
  overflow: auto;
  padding-right: 4px;
}

.plugin-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 152px;
  padding: 14px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
  text-align: left;
  cursor: pointer;
  transition: transform 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
}

.plugin-card:hover,
.plugin-card.active {
  transform: translateY(-2px);
  border-color: rgba(37, 99, 235, 0.5);
  box-shadow: 0 16px 34px rgba(37, 99, 235, 0.12);
}

.plugin-card.blocked,
.plugin-card.error {
  border-color: rgba(248, 113, 113, 0.55);
}

.plugin-card-head {
  display: flex;
  gap: 12px;
  align-items: center;
}

.plugin-card-head > div:last-child {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.plugin-card-head strong {
  color: var(--yui-text);
}

.plugin-card-head span,
.plugin-card p,
.plugin-card-meta span {
  color: var(--yui-muted);
  font-size: 12px;
}

.plugin-card p {
  display: -webkit-box;
  min-height: 38px;
  margin: 0;
  overflow: hidden;
  line-height: 1.55;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.plugin-avatar {
  display: grid;
  width: 42px;
  height: 42px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 14px;
  background: var(--yui-accent-soft);
  color: var(--yui-accent);
  font-weight: 800;
}

.plugin-card-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

@media (max-width: 760px) {
  .filter-bar {
    grid-template-columns: 1fr;
  }
}
</style>
