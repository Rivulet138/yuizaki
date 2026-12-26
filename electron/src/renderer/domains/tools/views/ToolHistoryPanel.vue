<template>
  <section class="bottom-grid">
        <article class="panel-card plugin-panel">
          <div class="section-heading compact">
            <div>
              <h3>{{ t('tools.source.plugin') }}</h3>
            </div>
            <el-tag :type="pluginHealthTagType" effect="light">{{ pluginHealthLabel }}</el-tag>
          </div>
          <div v-if="pluginTools.length" class="plugin-list">
            <div v-for="tool in pluginTools" :key="tool.id" class="mini-item">
              <strong>{{ tool.name }}</strong>
              <span>{{ tool.desc || t('tools.history.pluginNoDescription') }}</span>
            </div>
          </div>
          <el-empty v-else :description="t('tools.history.emptyPluginTools')" :image-size="64" />
        </article>

        <article class="panel-card log-panel">
          <div class="section-heading compact">
            <div>
              <h3>{{ t('tools.history.recentTitle') }}</h3>
            </div>
            <el-tag effect="plain">{{ t('tools.history.recordCount', { count: recentToolLogs.length }) }}</el-tag>
          </div>
          <div v-if="recentToolLogs.length" class="log-list">
            <div v-for="(log, idx) in recentToolLogs" :key="`${log.sortKey}-${idx}`" class="log-item">
              <span>{{ log.time }}</span>
              <el-tag size="small" :title="log.source" :type="toolLogTagType(log.actionStatus || log.status)" effect="plain">{{ toolActionStatusLabel(log.actionStatus || log.status) }}</el-tag>
              <strong>{{ log.text }}</strong>
              <small v-if="log.evidence?.length" class="log-evidence">{{ log.evidence[0] }}</small>
            </div>
          </div>
          <el-empty v-else :description="t('tools.history.emptyLogs')" :image-size="64" />
        </article>
  </section>
</template>

<script setup lang="ts">
import { ElEmpty, ElTag } from 'element-plus'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/tag/style/css'
import { t } from '@/i18n'
import type { PluginToolCapabilityContribution } from '../../../../shared/plugin'
import { toolActionStatusLabel } from '../toolActionProjection'
import { toolLogTagType, type ToolLogItem } from '../toolLogProjection'

defineProps<{
  pluginTools: PluginToolCapabilityContribution[]
  pluginHealthTagType: 'success' | 'warning' | 'danger' | 'info' | 'primary'
  pluginHealthLabel: string
  recentToolLogs: ToolLogItem[]
}>()
</script>

<style scoped src="./ToolHistoryPanel.css"></style>
