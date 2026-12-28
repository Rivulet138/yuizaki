<template>
  <el-card class="panel-card extension-card" shadow="never">
    <template #header>
      <div class="card-head">
        <div>
          <strong>{{ t('governance.category.agentPlugins') }}</strong>
        </div>
        <RouterLink :to="desktopPluginsRoute">{{ t('navigation.plugins.title') }}</RouterLink>
      </div>
    </template>
    <AsyncState :loading="agentPluginsRequest.loading" :error="agentPluginsRequest.error" :show-retry="false">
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
import { RouterLink } from 'vue-router'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { t } from '@/i18n'
import type { useSystemDomain } from '../composables/useSystemDomain'
import { systemClient } from '@/api/client'
import { describeError } from '@/shared/errors/describe-error'

const props = defineProps<{
  system: Pick<ReturnType<typeof useSystemDomain>,
    'agentPlugins'
    | 'agentPluginsRequest'
    | 'toggleAgentPluginRequest'
    | 'updateAgentPluginConfigRequest'
    | 'loadAgentPlugins'
    | 'toggleAgentPlugin'
    | 'updateAgentPluginConfig'>
  desktopPluginsRoute: string
}>()
const {
  agentPlugins,
  agentPluginsRequest,
  toggleAgentPluginRequest,
  updateAgentPluginConfigRequest,
  loadAgentPlugins,
  toggleAgentPlugin,
  updateAgentPluginConfig,
} = props.system
const pluginConfigDrafts = reactive<Record<string, string>>({})
const togglingAgentPluginIds = reactive(new Set<string>())
const agentPluginRows = computed(() => agentPlugins.value?.plugins || [])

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

const agentPluginMutationError = computed(() => toggleAgentPluginRequest.error || updateAgentPluginConfigRequest.error)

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
.panel-card {
  border: 1px solid var(--yui-border);
  background: var(--yui-surface);
  box-shadow: var(--yui-shadow-card);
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

@media (max-width: 760px) {

  .card-head,
  .action-row {
    align-items: flex-start;
  }

  .card-head,
  .action-row {
    flex-direction: column;
  }

  .agent-plugin-main,
  .plugin-config-row {
    flex-direction: column;
  }
}
</style>
