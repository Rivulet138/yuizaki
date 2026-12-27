<template>
  <el-card class="panel-card extension-card" shadow="never">
    <template #header>
      <div class="card-head">
        <div>
          <strong>{{ t('governance.extensionsTitle') }}</strong>
          <span>{{ t('governance.extensionsSubtitle') }}</span>
        </div>
        <el-button plain size="small" :loading="agentPluginsRequest.loading" @click="refreshExtensions">{{ t('governance.refreshExtensions') }}</el-button>
      </div>
    </template>
    <AsyncState :loading="extensionLoading" :error="extensionError" :show-retry="false">
      <div class="host-grid">
        <article v-for="host in extensionHosts" :key="host.label" class="host-card" :class="host.tone">
          <span>{{ host.label }}</span>
          <strong>{{ host.value }}</strong>
          <small>{{ host.detail }}</small>
        </article>
      </div>
      <el-alert v-if="agentPluginMutationError" class="panel-alert" :title="agentPluginMutationError" type="error" show-icon :closable="false" />
      <div v-if="agentPluginRows.length" class="agent-plugin-list" :aria-label="t('governance.agentPluginListAria')">
        <article v-for="plugin in agentPluginRows" :key="plugin.id" class="agent-plugin-item" :class="{ disabled: !plugin.enabled, broken: plugin.error }">
          <div class="agent-plugin-main">
            <div>
              <strong>{{ plugin.name || plugin.id }}</strong>
              <span v-if="plugin.version">{{ t('governance.version', { value: plugin.version }) }}</span>
            </div>
            <div class="action-row">
              <el-tag size="small" :type="plugin.loaded ? 'success' : plugin.error ? 'danger' : 'info'">{{ plugin.loaded ? t('governance.loaded') : plugin.error ? t('governance.loadError') : t('governance.notLoaded') }}</el-tag>
              <el-button size="small" plain :loading="togglingAgentPluginIds.has(plugin.id)" @click="reloadAgentPluginItem(plugin.id)">{{ t('governance.reloadPlugin') }}</el-button>
              <el-switch
                :model-value="plugin.enabled"
                size="small"
                :disabled="togglingAgentPluginIds.has(plugin.id)"
                @change="(value) => toggleAgentPluginItem(plugin.id, Boolean(value))"
              />
            </div>
          </div>
          <el-alert v-if="plugin.error" class="plugin-error" :title="plugin.error" type="error" show-icon :closable="false" />
          <div class="plugin-config-row">
            <el-input
              v-model="pluginConfigDrafts[plugin.id]"
              type="textarea"
              :autosize="{ minRows: 2, maxRows: 6 }"
              resize="vertical"
              spellcheck="false"
            />
            <el-button size="small" type="primary" plain :loading="updateAgentPluginConfigRequest.loading" @click="saveAgentPluginConfig(plugin.id)">{{ t('governance.saveConfig') }}</el-button>
          </div>
        </article>
      </div>
      <el-empty v-else :description="t('governance.emptyAgentPlugins')" :image-size="60" />
      <div class="contribution-matrix">
        <div class="matrix-head">{{ t('governance.matrixHead') }}</div>
        <div>{{ t('governance.category.electronPlugins') }}</div>
        <div>{{ t('governance.category.agentPlugins') }}</div>
        <div>MCP</div>
        <template v-for="row in contributionComparisonRows" :key="row.category">
          <div class="matrix-category">{{ contributionCategoryLabel(row.category) }}</div>
          <div>{{ row.electron }}</div>
          <div>{{ row.agent }}</div>
          <div>{{ row.mcp }}</div>
        </template>
      </div>
    </AsyncState>
  </el-card>
</template>

<script setup lang="ts">
import { ElAlert, ElButton, ElCard, ElEmpty, ElInput, ElMessage, ElSwitch, ElTag } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/switch/style/css'
import 'element-plus/es/components/tag/style/css'
import { computed, reactive, watch } from 'vue'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { t } from '@/i18n'
import type { useSystemDomain } from '../composables/useSystemDomain'
import { createGovernancePresentation } from '../governancePresentation'
import { systemClient } from '@/api/client'
import { describeError } from '@/shared/errors/describe-error'
import type { RuntimeContributionSummary } from '@/../shared/agent'
import type { PluginContributionSummary } from '@/../shared/plugin'
import type { usePluginDomain } from '../../plugin/composables/usePluginDomain'
import { countEnabledPlugins } from '../pluginStatus'

const props = defineProps<{
  system: Pick<ReturnType<typeof useSystemDomain>,
    'mcp'
    | 'mcpRequest'
    | 'agentPlugins'
    | 'agentPluginsRequest'
    | 'connectorsRequest'
    | 'toggleAgentPluginRequest'
    | 'updateAgentPluginConfigRequest'
    | 'loadMcp'
    | 'loadAgentPlugins'
    | 'loadConnectors'
    | 'toggleAgentPlugin'
    | 'updateAgentPluginConfig'>
  plugins: Pick<ReturnType<typeof usePluginDomain>, 'payload' | 'pluginsRequest' | 'loadPlugins'>
}>()
const {
  mcp,
  mcpRequest,
  agentPlugins,
  agentPluginsRequest,
  connectorsRequest,
  toggleAgentPluginRequest,
  updateAgentPluginConfigRequest,
  loadMcp,
  loadAgentPlugins,
  loadConnectors,
  toggleAgentPlugin,
  updateAgentPluginConfig,
} = props.system
const {
  payload: electronPluginSnapshot,
  pluginsRequest,
  loadPlugins: loadElectronPlugins,
} = props.plugins
const { contributionCategoryLabel } = createGovernancePresentation(t)

const pluginConfigDrafts = reactive<Record<string, string>>({})
const togglingAgentPluginIds = reactive(new Set<string>())
const mcpContributionSummary = computed(() => mcp.value?.contributionSummary || [])
const agentPluginRows = computed(() => agentPlugins.value?.plugins || [])
const agentPluginContributionSummary = computed(() => agentPlugins.value?.contributionSummary || [])
const electronPluginContributionSummary = computed(() => electronPluginSnapshot.value?.contributionSummary || [])

const formatPluginConfig = (config?: Record<string, unknown>) => JSON.stringify(config ?? {}, null, 2)

watch(agentPluginRows, (rows) => {
  const activeIds = new Set(rows.map((plugin) => plugin.id))
  rows.forEach((plugin) => {
    if (pluginConfigDrafts[plugin.id] === undefined) {
      pluginConfigDrafts[plugin.id] = formatPluginConfig(plugin.config)
    }
  })
  Object.keys(pluginConfigDrafts).forEach((pluginId) => {
    if (!activeIds.has(pluginId)) {
      delete pluginConfigDrafts[pluginId]
    }
  })
}, { immediate: true })

type ContributionCategory = RuntimeContributionSummary['category']
type ContributionSummaryItem = RuntimeContributionSummary | PluginContributionSummary

const contributionCategories: ContributionCategory[] = ['ui', 'capability', 'event', 'policy']
const contributionCount = (items: readonly ContributionSummaryItem[], category: ContributionCategory) => items.find((item) => item.category === category)?.count || 0
const contributionComparisonRows = computed(() => contributionCategories.map((category) => ({
  category,
  electron: contributionCount(electronPluginContributionSummary.value, category),
  agent: contributionCount(agentPluginContributionSummary.value, category),
  mcp: contributionCount(mcpContributionSummary.value, category),
})))

const extensionLoading = computed(() => agentPluginsRequest.loading || pluginsRequest.loading || mcpRequest.loading || connectorsRequest.loading)
const extensionError = computed(() => agentPluginsRequest.error || pluginsRequest.error || mcpRequest.error)
const agentPluginMutationError = computed(() => toggleAgentPluginRequest.error || updateAgentPluginConfigRequest.error)

const extensionHosts = computed(() => [
  {
    label: t('governance.category.agentPlugins'),
    value: agentPluginRows.value.length,
    detail: t('governance.enabledCount', { count: agentPluginRows.value.filter((item) => item.enabled).length }),
    tone: 'blue',
  },
  {
    label: t('governance.category.electronPlugins'),
    value: electronPluginSnapshot.value?.plugins.length ?? 0,
    detail: t('governance.enabledCount', { count: countEnabledPlugins(electronPluginSnapshot.value?.pluginStates ?? []) }),
    tone: 'violet',
  },
  {
    label: t('governance.category.mcpContributions'),
    value: mcpContributionSummary.value.reduce((total, item) => total + item.count, 0),
    detail: t('governance.category.mcpDetail'),
    tone: 'green',
  },
])

const refreshExtensions = async () => {
  await Promise.all([loadAgentPlugins(), loadElectronPlugins(), loadMcp(), loadConnectors()])
}

const toggleAgentPluginItem = async (pluginId: string, enabled: boolean) => {
  togglingAgentPluginIds.add(pluginId)
  try {
    const result = await toggleAgentPlugin(pluginId, enabled)
    if (result?.error) ElMessage.error(result.error)
  } finally {
    togglingAgentPluginIds.delete(pluginId)
  }
}

const reloadAgentPluginItem = async (pluginId: string) => {
  togglingAgentPluginIds.add(pluginId)
  try {
    const result = await systemClient.reloadAgentPlugin(pluginId)
    if (result.error) ElMessage.error(result.error)
    await loadAgentPlugins()
  } catch (error) {
    ElMessage.error(describeError(error))
  } finally {
    togglingAgentPluginIds.delete(pluginId)
  }
}

const saveAgentPluginConfig = async (pluginId: string) => {
  const rawConfig = pluginConfigDrafts[pluginId]?.trim() || '{}'
  let config: unknown
  try {
    config = JSON.parse(rawConfig)
  } catch {
    ElMessage.error(t('governance.toast.pluginConfigInvalidJson'))
    return
  }

  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    ElMessage.error(t('governance.toast.pluginConfigNotObject'))
    return
  }

  const result = await updateAgentPluginConfig(pluginId, config as Record<string, unknown>)
  if (result?.ok) {
    ElMessage.success(t('governance.toast.pluginConfigSaved'))
  } else if (result?.error) {
    ElMessage.error(result.error)
  }
}
</script>

<style scoped>
.host-grid {
  display: grid;
  gap: 14px;
}

.host-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin-bottom: 14px;
}

.panel-card,
.host-card {
  border: 1px solid var(--yui-border);
  background: var(--yui-surface);
  box-shadow: var(--yui-shadow-card);
}

.host-card {
  display: flex;
  min-height: 112px;
  flex-direction: column;
  justify-content: space-between;
  padding: 16px;
  border-radius: var(--yui-radius-card);
}

.host-card span,
.host-card small {
  color: var(--yui-muted);
}

.host-card strong {
  color: var(--yui-text);
  font-size: 26px;
  letter-spacing: 0;
}

.host-card.green { background: var(--yui-success-soft); }
.host-card.blue { background: var(--yui-accent-soft); }
.host-card.violet { background: var(--yui-accent-soft); }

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

.agent-plugin-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.panel-alert {
  margin-bottom: 12px;
  border-radius: 14px;
}

.agent-plugin-list {
  margin-bottom: 14px;
}

.agent-plugin-item {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
}

.agent-plugin-item.disabled {
  opacity: 0.76;
}

.agent-plugin-item.broken {
  border-color: rgba(239, 68, 68, 0.24);
  background: var(--yui-danger-soft);
}

.agent-plugin-main,
.plugin-config-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.agent-plugin-main > div:first-child {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.agent-plugin-main strong {
  color: var(--yui-text);
}

.agent-plugin-main span {
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.plugin-config-row :deep(.el-textarea) {
  min-width: 0;
}

.plugin-config-row {
  align-items: stretch;
}

.plugin-error {
  border-radius: var(--yui-radius-card);
}

.contribution-matrix {
  display: grid;
  grid-template-columns: 1.2fr repeat(3, 1fr);
  overflow: hidden;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
}

.contribution-matrix > div {
  padding: 12px;
  border-bottom: 1px solid var(--yui-border);
  color: var(--yui-muted);
  font-size: 13px;
}

.contribution-matrix > div:nth-child(-n + 4) {
  background: rgba(15, 23, 42, 0.92);
  color: #e2e8f0;
  font-weight: 800;
}

.matrix-category {
  font-weight: 800;
  color: var(--yui-text) !important;
}

@media (max-width: 1200px) {
  .host-grid {
    grid-template-columns: 1fr;
  }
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

  .contribution-matrix {
    grid-template-columns: 1fr;
  }

  .agent-plugin-main,
  .plugin-config-row {
    flex-direction: column;
  }
}
</style>
