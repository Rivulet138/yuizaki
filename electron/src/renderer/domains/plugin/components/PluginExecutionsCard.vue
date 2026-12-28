<template>
  <el-card class="panel-card" shadow="never">
    <template #header>
      <div class="card-head compact">
        <strong>{{ t('pluginPanel.runningTitle') }}</strong>
        <el-tag type="info">{{ t('pluginPanel.recordCount', { count: selectedPluginState?.activeExecutions.length ?? 0 }) }}</el-tag>
      </div>
    </template>
    <el-empty v-if="selectedPluginState == null || selectedPluginState.activeExecutions.length === 0" :description="t('pluginPanel.emptyRunning')" :image-size="56" />
    <el-table v-else :data="selectedPluginState.activeExecutions" size="small" stripe>
      <el-table-column prop="routeId" :label="t('pluginPanel.columnRoute')" min-width="140" />
      <el-table-column prop="startedAt" :label="t('pluginPanel.columnStartedAt')" min-width="160" />
      <el-table-column prop="status" :label="t('pluginPanel.columnStatus')" min-width="210">
        <template #default="scope">
          <el-tag size="small" type="info">{{ cancellationStates[scope.row.invocationId] && scope.row.status === 'running' ? t('pluginPanel.cancelAwaiting') : executionStatusLabel(scope.row.status) }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column :label="t('pluginPanel.columnActions')" width="100">
        <template #default="scope">
          <el-button
            link
            type="danger"
            :loading="cancellingInvocationIds.has(scope.row.invocationId)"
            :disabled="!selectedPlugin?.execution.allowCancellation || cancellingInvocationIds.has(scope.row.invocationId)"
            @click="selectedPlugin && emit('cancel', selectedPlugin.id, scope.row.routeId, scope.row.invocationId)"
          >
            {{ t('pluginPanel.actionCancel') }}
          </el-button>
        </template>
      </el-table-column>
    </el-table>
  </el-card>
</template>

<script setup lang="ts">
import { ElButton, ElCard, ElEmpty, ElTable, ElTableColumn, ElTag } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/table/style/css'
import 'element-plus/es/components/table-column/style/css'
import 'element-plus/es/components/tag/style/css'
import { t } from '@/i18n'
import type { DesktopPetPlugin, PluginExecutionStatus, PluginRuntimeState } from '../../../../shared/plugin'

defineProps<{
  selectedPlugin?: DesktopPetPlugin
  selectedPluginState?: PluginRuntimeState
  cancellingInvocationIds: Set<string>
  cancellationStates: Record<string, string>
}>()

const emit = defineEmits<{
  cancel: [pluginId: string, routeId: string, invocationId: string]
}>()

const executionStatusLabel = (status: PluginExecutionStatus) => {
  const labels: Record<PluginExecutionStatus, string> = {
    running: t('pluginPanel.executionRunning'),
    cancelled: t('pluginPanel.executionCancelled'),
    timed_out: t('pluginPanel.executionTimedOut'),
  }
  return Object.hasOwn(labels, status) ? labels[status] : t('pluginPanel.statusUnknown')
}
</script>
