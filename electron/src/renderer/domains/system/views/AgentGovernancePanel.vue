<template>
  <PanelShell :title="t('governance.title')" tone="admin">
    <p v-if="deliveryNotice" role="status">{{ deliveryNotice }}</p>
    <section v-if="deliveryRecoveryRows.length" :aria-label="t('governance.deliveryRecovery')" style="overflow-wrap: anywhere">
      <div v-for="row in deliveryRecoveryRows" :key="row.operationKey">
        <p>{{ row.connectorId }} · {{ row.deliveryKey }} · {{ row.snapshot?.found ? connectorDeliveryStatusLabel(row.snapshot.status) : t('governance.deliveryUnknown') }}</p>
        <el-button size="small" plain :loading="queryingDeliveryKeys.has(row.operationKey)" @click="queryUnknownDelivery(row.connectorId, row.deliveryKey)">{{ t('governance.deliveryQueryOriginal') }}</el-button>
        <el-button v-if="row.snapshot?.delivery?.retryable && !uncertainDeliveries[row.operationKey]" size="small" plain :loading="retryingDeliveryKeys.has(row.deliveryKey)" @click="retryDeliveryItem(row.connectorId, row.deliveryKey)">{{ t('governance.deliveryRetryOriginal') }}</el-button>
        <template v-if="row.snapshot?.delivery?.resolvable">
          <el-button size="small" plain :disabled="resolvingEventIds.has(row.eventId)" @click="resolveConnectorEventItem(row.connectorId, row.eventId, 'delivered', row.deliveryKey)">{{ t('governance.deliveryConfirmSent') }}</el-button>
          <el-button size="small" plain :disabled="resolvingEventIds.has(row.eventId)" @click="resolveConnectorEventItem(row.connectorId, row.eventId, 'failed', row.deliveryKey)">{{ t('governance.deliveryConfirmFailed') }}</el-button>
        </template>
      </div>
    </section>
    <p v-if="credentialNotice" role="status">{{ credentialNotice }}</p>
    <p v-if="bridgePollingError" role="status">{{ bridgePollingError }}</p>
    <p v-if="pageLifecycle.refreshError.value" role="alert">{{ pageLifecycle.refreshError.value }}</p>
    <div class="governance-console">
      <section class="governance-toolbar" :aria-label="t('governance.actionsAria')">
        <div>
          <strong>{{ governancePosture }}</strong>
        </div>
        <div class="toolbar-actions">
          <el-tag :type="governancePostureTagType">{{ governancePosture }}</el-tag>
          <el-button type="primary" :loading="refreshing" @click="pageLifecycle.reload">{{ t('governance.refreshSnapshot') }}</el-button>
        </div>
      </section>

      <nav class="governance-view-nav" :aria-label="t('governance.viewsAria')" role="tablist">
        <button
          v-for="view in governanceViews"
          :key="view.id"
          type="button"
          role="tab"
          class="governance-view-button"
          :class="{ active: activeGovernanceView === view.id }"
          :aria-selected="activeGovernanceView === view.id"
          @click="activeGovernanceView = view.id"
        >
          {{ view.label }}
        </button>
      </nav>

      <el-card v-show="activeGovernanceView === 'connectors'" class="panel-card connector-card" shadow="never">
        <template #header>
          <div class="card-head">
            <div>
              <strong>{{ t('governance.connectorsTitle') }}</strong>
              <span>{{ t('governance.connectorsSummary', { running: connectorSummary.running, uninstalled: connectorSummary.uninstalled, failures: connectorSummary.failures }) }}</span>
            </div>
            <el-button plain size="small" :loading="connectorsRequest.loading" @click="loadConnectors">{{ t('governance.refreshConnectors') }}</el-button>
          </div>
        </template>
        <AsyncState :loading="connectorsRequest.loading" :error="connectorsRequest.error" :show-retry="false">
          <el-alert v-if="connectorMutationError" class="panel-alert" :title="connectorMutationError" type="error" show-icon :closable="false" />
          <div v-if="connectorRows.length" class="connector-list">
            <article v-for="connector in connectorRows" :key="connector.id" class="connector-item" :class="`connector-${connector.state}`">
              <div class="connector-main">
                <div>
                  <strong>{{ connector.name }}</strong>
                  <span>{{ connector.kind }} · {{ connector.permissionScope }}</span>
                </div>
                <el-tag size="small" :type="connectorTagType(connector.state)">{{ connectorStateLabel(connector.state) }}</el-tag>
              </div>
              <p>{{ connector.message }}</p>
              <div class="connector-meta">
                <span>{{ t('governance.connectorCapabilities', { names: connector.capabilities.join(t('governance.listSeparator')) }) }}</span>
                <span>{{ t('governance.connectorDataFlow', { names: connector.dataFlow.join(t('governance.flowSeparator')) }) }}</span>
                <span v-if="connector.readiness">{{ t('governance.connectorReadiness', { value: connectorReadinessLabel(connector.readiness) }) }}</span>
              </div>
              <div class="connector-footer">
                <small v-if="connector.experimental">{{ t('governance.connectorExperimental') }}</small>
                <el-button
                  v-if="connector.canDisable && connector.state !== 'disabled'"
                  type="danger"
                  link
                  size="small"
                  :loading="disablingConnectorIds.has(connector.id)"
                  :disabled="disablingConnectorIds.has(connector.id)"
                  @click="disableConnectorItem(connector.id)"
                >
                  {{ t('governance.connectorDisable') }}
                </el-button>
              </div>
            </article>
          </div>
          <el-empty v-else :description="t('governance.emptyConnectors')" :image-size="64" />
          <el-tabs v-model="activeConnectorId" class="connector-config-tabs">
            <el-tab-pane v-for="connectorId in messageConnectorIds" :key="connectorId" :label="connectorDisplayName(connectorId)" :name="connectorId" lazy>
            <ConnectorConfigPane :connector-id="connectorId" :api="connectorPaneApi" />
            </el-tab-pane>
          </el-tabs>
        </AsyncState>
      </el-card>

      <section v-show="activeGovernanceView === 'mcp' || activeGovernanceView === 'permissions'" class="governance-grid" :class="{ 'single-view': activeGovernanceView === 'permissions' }">
        <AgentGovernanceMcpCard
          v-show="activeGovernanceView === 'mcp'"
          :system="system"
          :mcp-rows="mcpRows"
          :failing-mcp-count="failingMcpCount"
        />

        <aside class="side-stack">
          <McpRegistrationCard
            v-show="activeGovernanceView === 'mcp'"
            :mcp-presets="mcpPresets"
            :add-mcp-request="addMcpRequest"
            :install-mcp-preset-request="installMcpPresetRequest"
            :add-mcp="addMcp"
            :install-mcp-preset="installMcpPreset"
          />
          <AgentGovernancePermissionsCard v-show="activeGovernanceView === 'permissions'" :system="system" />
        </aside>
      </section>

      <section v-show="activeGovernanceView === 'extensions' || activeGovernanceView === 'permissions'" class="governance-grid lower-grid single-view">
        <AgentGovernanceExtensionsCard v-show="activeGovernanceView === 'extensions'" :system="system" :plugins="plugins" />
        <AgentGovernanceAuditCard v-show="activeGovernanceView === 'permissions'" :system="system" />
      </section>
    </div>
  </PanelShell>
</template>

<script setup lang="ts">
import { ElAlert, ElButton, ElCard, ElEmpty, ElTabPane, ElTabs, ElTag } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/tab-pane/style/css'
import 'element-plus/es/components/tabs/style/css'
import 'element-plus/es/components/tag/style/css'
import { computed, ref } from 'vue'
import PanelShell from '@/shared/components/panel/PanelShell.vue'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { t } from '@/i18n'
import { usePanelLifecycle } from '@/app/composables/usePanelLifecycle'
import { useUiCapabilities } from '@/app/composables/useUiCapabilities'
import AgentGovernanceAuditCard from '../components/AgentGovernanceAuditCard.vue'
import AgentGovernanceExtensionsCard from '../components/AgentGovernanceExtensionsCard.vue'
import AgentGovernanceMcpCard from '../components/AgentGovernanceMcpCard.vue'
import AgentGovernancePermissionsCard from '../components/AgentGovernancePermissionsCard.vue'
import ConnectorConfigPane from '../components/ConnectorConfigPane.vue'
import McpRegistrationCard from '../components/McpRegistrationCard.vue'
import { messageConnectorIds } from '../components/connector-pane'
import type { MessageConnectorId } from '../components/connector-pane'
import { useAgentGovernanceConnectors } from '../composables/useAgentGovernanceConnectors'
import { useAgentGovernanceMcp } from '../composables/useAgentGovernanceMcp'
import { useSystemDomain } from '../composables/useSystemDomain'
import { usePluginDomain } from '../../plugin/composables/usePluginDomain'
import { createGovernancePresentation } from '../governancePresentation'

const { connectorStateLabel, connectorReadinessLabel, connectorDisplayName, connectorTagType } = createGovernancePresentation(t)
type GovernanceViewId = 'connectors' | 'mcp' | 'permissions' | 'extensions'

const governanceViews = computed<Array<{ id: GovernanceViewId; label: string }>>(() => [
  { id: 'connectors', label: t('governance.view.connectors') },
  { id: 'mcp', label: 'MCP' },
  { id: 'permissions', label: t('governance.view.permissions') },
  { id: 'extensions', label: t('governance.view.extensions') },
])
const activeGovernanceView = ref<GovernanceViewId>('connectors')
const activeConnectorId = ref<MessageConnectorId>('telegram')

const system = useSystemDomain()
const {
  permissions,
  mcp,
  permissionsRequest,
  mcpRequest,
  addMcpRequest,
  installMcpPresetRequest,
  agentPluginsRequest,
  connectorsRequest,
  loadPermissions,
  loadMcp,
  addMcp,
  installMcpPreset,
  loadAgentPlugins,
  loadConnectors,
  loadConnectorDeliveries,
  loadConnectorAccount,
  loadQqBridge,
} = system
const plugins = usePluginDomain()
const { pluginsRequest, loadPlugins: loadElectronPlugins } = plugins
const uiCapabilities = useUiCapabilities()

const {
  connectorRows,
  connectorSummary,
  connectorMutationError,
  disablingConnectorIds,
  disableConnectorItem,
  connectorPaneApi,
  deliveryNotice,
  deliveryRecoveryRows,
  connectorDeliveryStatusLabel,
  queryingDeliveryKeys,
  queryUnknownDelivery,
  uncertainDeliveries,
  retryingDeliveryKeys,
  retryDeliveryItem,
  resolvingEventIds,
  resolveConnectorEventItem,
  credentialNotice,
  bridgePollingError,
  loadConnectorConfigs,
  refreshUnknownDeliveries,
  resetBridgePolling,
  syncBridgePolling,
  stopBridgePolling,
} = useAgentGovernanceConnectors(system, () => pageLifecycle.active.value)
const { mcpRows, failingMcpCount } = useAgentGovernanceMcp(mcp)
const mcpPresets = computed(() => mcp.value?.presets || [])
const rememberedRuleCount = computed(() => Object.keys(permissions.value?.remembered || {}).length)
const refreshing = computed(() => mcpRequest.loading || permissionsRequest.loading || agentPluginsRequest.loading || pluginsRequest.loading || connectorsRequest.loading)

const governancePosture = computed(() => {
  if (failingMcpCount.value > 0) return t('governance.posture.reviewMcp')
  if (mcpRows.value.length === 0 && rememberedRuleCount.value === 0) return t('governance.posture.awaitingSnapshot')
  return t('governance.posture.stable')
})

const governancePostureTagType = computed(() => {
  if (failingMcpCount.value > 0) return 'danger'
  if (mcpRows.value.length === 0 && rememberedRuleCount.value === 0) return 'info'
  return 'success'
})

const refreshGovernance = async () => {
  await Promise.all([
    loadPermissions(), loadMcp(), loadAgentPlugins(), loadElectronPlugins(), loadConnectors(), loadConnectorConfigs(),
    ...messageConnectorIds.map((connectorId) => loadConnectorDeliveries(connectorId)),
    loadConnectorAccount('qq'), loadConnectorAccount('wechat'),
  ])
}

const pageLifecycle = usePanelLifecycle(async () => {
  resetBridgePolling()
  await Promise.all([refreshGovernance(), loadQqBridge(), uiCapabilities.refresh()])
  if (pageLifecycle.active.value) await refreshUnknownDeliveries()
  syncBridgePolling()
}, stopBridgePolling)
</script>

<style scoped src="./AgentGovernancePanel.css"></style>
