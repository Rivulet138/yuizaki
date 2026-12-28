<template>
  <el-card class="panel-card detail-card" shadow="never">
    <template #header>
      <div class="card-head">
        <div>
          <strong>{{ selectedPlugin?.name ?? t('pluginPanel.selectHint') }}</strong>
        </div>
        <el-tag :type="statusTagType(selectedPluginState?.status)">{{ statusLabel(selectedPluginState?.status) }}</el-tag>
      </div>
    </template>

    <div v-if="selectedPlugin" class="detail-stack">
      <div class="detail-block skill-benefit-block">
        <label>{{ t('pluginPanel.detailCapabilities') }}</label>
        <p class="skill-benefit-text">{{ selectedSkillSummary }}</p>
        <div v-if="selectedPlugin.petEvents?.length" class="tag-wrap">
          <el-tag v-for="event in selectedPlugin.petEvents" :key="`${event.event}-${event.routeId || 'local'}`" type="info">
            {{ petEventRouteLabel(event) }}
          </el-tag>
        </div>
      </div>

      <div v-if="selectedPetEventRows.length" class="detail-block pet-trigger-block">
        <label>{{ t('pluginPanel.detailEvents') }}</label>
        <div class="pet-trigger-list">
          <div v-for="event in selectedPetEventRows" :key="`${event.event}-${event.routeId || 'local'}`" class="pet-trigger-row">
            <div class="pet-trigger-head">
              <strong>{{ event.label }}</strong>
              <el-tag size="small" :type="event.routeId ? 'success' : 'info'">{{ event.routeLabel }}</el-tag>
            </div>
            <p>{{ event.descriptionText }}</p>
            <small>{{ event.trigger }}</small>
            <small>{{ event.payloadHint }}</small>
          </div>
        </div>
      </div>

      <div class="detail-block risk-block">
        <label>{{ t('pluginPanel.detailComposition') }}</label>
        <div class="tag-wrap">
          <el-tag v-if="selectedPlugin.toolCapabilities?.length" type="success">{{ t('pluginPanel.compositionTools', { count: selectedPlugin.toolCapabilities.length }) }}</el-tag>
          <el-tag v-if="selectedPlugin.modelProviders?.length" type="warning">{{ t('pluginPanel.compositionModels', { count: selectedPlugin.modelProviders.length }) }}</el-tag>
          <el-tag v-if="selectedPlugin.petEvents?.length" type="info">{{ t('pluginPanel.compositionPetEvents', { count: selectedPlugin.petEvents.length }) }}</el-tag>
          <el-tag v-if="permissionCount > 0" type="danger">{{ t('pluginPanel.compositionPermissions', { count: permissionCount }) }}</el-tag>
          <el-tag v-if="selectedPluginState?.executionIsolation === 'node-permission-process'" type="success">{{ t('pluginPanel.isolationRestricted') }}</el-tag>
          <el-tag v-if="selectedPluginState?.stats.totalInvocations" type="info">{{ t('pluginPanel.compositionInvocations', { count: selectedPluginState.stats.totalInvocations }) }}</el-tag>
        </div>
      </div>

      <div class="detail-block">
        <label>{{ t('pluginPanel.detailPermissions') }}</label>
        <div class="tag-wrap permission-tags">
          <el-tag v-for="routeId in selectedPlugin.permissions.routes" :key="`route:${routeId}`" type="primary">{{ t('pluginPanel.permissionRoute', { id: routeId }) }}</el-tag>
          <el-tag v-for="toolId in selectedPlugin.permissions.toolScopes" :key="`tool:${toolId}`" type="success">{{ t('pluginPanel.permissionTool', { id: toolId }) }}</el-tag>
          <el-tag v-for="providerId in selectedPlugin.permissions.modelScopes" :key="`model:${providerId}`" type="warning">{{ t('pluginPanel.permissionModel', { id: providerId }) }}</el-tag>
          <el-tag v-if="selectedPlugin.permissions.agentBridge" type="danger">{{ t('pluginPanel.permissionAgentBridge') }}</el-tag>
          <el-tag v-for="host in selectedPlugin.permissions.allowedHosts ?? []" :key="`host:${host}`" type="info">{{ t('pluginPanel.permissionHost', { host }) }}</el-tag>
          <el-tag v-for="allowedPath in selectedPlugin.permissions.allowedPaths ?? []" :key="`path:${allowedPath}`">
            {{ t('pluginPanel.permissionPath', { path: allowedPath }) }}
          </el-tag>
          <el-tag v-for="command in selectedPlugin.permissions.allowedCommands ?? []" :key="`command:${command}`" type="danger">{{ t('pluginPanel.permissionCommand', { command }) }}</el-tag>
          <span v-if="permissionCount === 0" class="muted-text">{{ t('pluginPanel.noExtraPermissions') }}</span>
        </div>
      </div>

      <div class="detail-block">
        <label>{{ t('pluginPanel.auditTitle') }}</label>
        <div class="kv-list">
          <div><strong>{{ t('pluginPanel.auditLastAtLabel') }}</strong>{{ selectedPluginState?.lastAuditAt ?? t('pluginPanel.notAvailable') }}</div>
          <div v-if="selectedPluginState?.lastError && selectedPluginState.lastError !== '—'">
            <strong>{{ t('pluginPanel.auditLastErrorLabel') }}</strong>{{ t('pluginPanel.latestRunFailed') }}
            <details><summary>{{ t('pluginPanel.technicalDetails') }}</summary><pre>{{ selectedPluginState.lastError }}</pre></details>
          </div>
          <div v-else><strong>{{ t('pluginPanel.auditLastErrorLabel') }}</strong>{{ t('pluginPanel.notAvailable') }}</div>
          <div><strong>{{ t('pluginPanel.auditOkLabel') }}</strong>{{ t('pluginPanel.auditOkValue', { count: selectedPluginState?.stats.okCount ?? 0 }) }}</div>
          <div><strong>{{ t('pluginPanel.auditErrorLabel') }}</strong>{{ t('pluginPanel.auditErrorValue', { count: selectedPluginState?.stats.errorCount ?? 0, timeouts: selectedPluginState?.stats.timeoutCount ?? 0, denied: selectedPluginState?.stats.deniedCount ?? 0 }) }}</div>
        </div>
        <el-alert
          v-for="issue in selectedPluginState?.validationIssues ?? []"
          :key="`${issue.field}-${issue.message}`"
          :title="`${issue.field}: ${issue.message}`"
          :type="issue.severity === 'error' ? 'error' : 'warning'"
          :closable="false"
          style="margin-top: 8px"
        />
      </div>
    </div>
    <el-empty v-else :description="t('pluginPanel.emptySelection')" />
  </el-card>
</template>

<script setup lang="ts">
import { ElAlert, ElCard, ElEmpty, ElTag } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/tag/style/css'
import { computed } from 'vue'
import { t } from '@/i18n'
import { describePetEvent } from '@/i18n/petEventText'
import { getDesktopPetEventDefinition } from '../../../../shared/plugin'
import type { DesktopPetPlugin, PluginPetEventSubscription, PluginRuntimeState } from '../../../../shared/plugin'
import { petEventLabel, pluginPermissionCount, pluginSkillSummary, statusLabel, statusTagType } from '../pluginPresentation'

const props = defineProps<{
  selectedPlugin?: DesktopPetPlugin
  selectedPluginState?: PluginRuntimeState
}>()

const petEventRouteLabel = (event: PluginPetEventSubscription) =>
  event.routeId
    ? t('pluginPanel.petEventTriggered', { event: petEventLabel(event.event), route: event.routeId })
    : t('pluginPanel.petEventDeclared', { event: petEventLabel(event.event) })

const buildPetEventRow = (event: PluginPetEventSubscription) => {
  const definition = describePetEvent(getDesktopPetEventDefinition(event.event))
  return {
    ...event,
    label: definition.label,
    trigger: definition.trigger,
    payloadHint: definition.payloadHint,
    routeLabel: event.routeId ? t('pluginPanel.routeCall', { route: event.routeId }) : t('pluginPanel.declaredOnly'),
    descriptionText: event.description || t('pluginPanel.petEventDescription', { label: definition.label }),
  }
}

const selectedSkillSummary = computed(() => props.selectedPlugin ? pluginSkillSummary(props.selectedPlugin) : '')
const selectedPetEventRows = computed(() => (props.selectedPlugin?.petEvents ?? []).map(buildPetEventRow))
const permissionCount = computed(() => props.selectedPlugin ? pluginPermissionCount(props.selectedPlugin) : 0)
</script>

<style scoped>
.muted-text {
  color: var(--yui-muted);
  font-size: 12px;
}

.tag-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.detail-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.detail-block {
  padding: 13px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
}

.detail-block label {
  display: block;
  margin-bottom: 10px;
  color: var(--yui-text);
  font-weight: 700;
}

.skill-benefit-text {
  margin: 0 0 10px;
  color: var(--yui-text);
  font-size: 13px;
  line-height: 1.6;
}

.pet-trigger-block {
  background: var(--yui-surface);
}

.pet-trigger-list {
  display: grid;
  gap: 10px;
}

.pet-trigger-row {
  display: grid;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--yui-border);
}

.pet-trigger-row:first-child {
  padding-top: 0;
  border-top: 0;
}

.pet-trigger-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.pet-trigger-head strong {
  color: var(--yui-text);
  font-size: 13px;
}

.pet-trigger-row p,
.pet-trigger-row small {
  margin: 0;
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.5;
}

.pet-trigger-row p {
  color: var(--yui-text);
}

.risk-block {
  background: var(--yui-accent-soft);
}

.permission-tags {
  max-height: 140px;
  overflow: auto;
}

.kv-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--yui-text);
  font-size: 13px;
  line-height: 1.55;
}
</style>
