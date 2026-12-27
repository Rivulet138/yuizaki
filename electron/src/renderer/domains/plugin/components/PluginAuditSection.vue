<template>
  <section class="lower-grid audit-grid">
    <el-card class="panel-card" shadow="never">
      <template #header>
        <div class="card-head compact">
          <strong>{{ t('pluginPanel.loadFailuresTitle') }}</strong>
          <el-tag :type="loadFailures.length > 0 ? 'danger' : 'success'">{{ t('pluginPanel.recordCount', { count: loadFailures.length }) }}</el-tag>
        </div>
      </template>
      <el-empty v-if="loadFailures.length === 0" :description="t('pluginPanel.emptyLoadFailures')" :image-size="56" />
      <el-table v-else :data="loadFailures" size="small" stripe height="220">
        <el-table-column prop="manifestPath" :label="t('pluginPanel.columnManifestPath')" min-width="220" />
        <el-table-column prop="pluginId" :label="t('pluginPanel.columnSkillName')" min-width="120" />
        <el-table-column prop="reason" :label="t('pluginPanel.columnReason')" min-width="220" />
      </el-table>
    </el-card>

    <el-card class="panel-card" shadow="never">
      <template #header>
        <div class="card-head compact">
          <strong>{{ t('pluginPanel.auditTitle') }}</strong>
          <el-tag type="info">{{ t('pluginPanel.recentCount', { count: auditLogs.length }) }}</el-tag>
        </div>
      </template>
      <el-empty v-if="auditLogs.length === 0" :description="t('pluginPanel.emptyAudit')" :image-size="56" />
      <el-table v-else :data="auditLogs" size="small" stripe height="240">
        <el-table-column prop="timestamp" :label="t('pluginPanel.columnTime')" min-width="160" />
        <el-table-column prop="pluginId" :label="t('pluginPanel.columnSkill')" min-width="130" />
        <el-table-column prop="routeId" :label="t('pluginPanel.columnRouteId')" min-width="110" />
        <el-table-column prop="status" :label="t('pluginPanel.columnResult')" width="96">
          <template #default="scope">
            <el-tag :type="auditTagType(scope.row.status)">{{ auditStatusLabel(scope.row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="detail" :label="t('pluginPanel.columnDetail')" min-width="220" />
      </el-table>
    </el-card>
  </section>
</template>

<script setup lang="ts">
import { ElCard, ElEmpty, ElTable, ElTableColumn, ElTag } from 'element-plus'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/table/style/css'
import 'element-plus/es/components/table-column/style/css'
import 'element-plus/es/components/tag/style/css'
import { t } from '@/i18n'
import type { PluginAuditRecord, PluginLoadFailure } from '../../../../shared/plugin'

defineProps<{
  loadFailures: PluginLoadFailure[]
  auditLogs: PluginAuditRecord[]
}>()

const auditTagType = (status: PluginAuditRecord['status']) => {
  if (status === 'ok') return 'success'
  if (status === 'denied') return 'warning'
  if (status === 'cancelled') return 'info'
  return 'danger'
}

const auditStatusLabel = (status: PluginAuditRecord['status']) => {
  const labels: Record<PluginAuditRecord['status'], string> = {
    ok: t('pluginPanel.auditOk'),
    error: t('pluginPanel.auditError'),
    timeout: t('pluginPanel.auditTimeout'),
    denied: t('pluginPanel.auditDenied'),
    cancelled: t('pluginPanel.auditCancelled'),
  }
  return labels[status]
}
</script>
