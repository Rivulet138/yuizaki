<template>
  <div class="browser-main">
    <div class="section-header browser-header">
      <div><h3>{{ activeFilterLabel }}</h3></div>
    </div>

    <div class="trace-toolbar">
      <el-input :model-value="traceSearch" :placeholder="t('trace.search.placeholder')" clearable @update:model-value="emit('update:traceSearch', String($event))">
        <template #prefix><span class="search-prefix">⌕</span></template>
      </el-input>
      <el-select :model-value="traceFilter" class="toolbar-select" :placeholder="t('trace.search.typePlaceholder')" @update:model-value="emit('update:traceFilter', $event)">
        <el-option :label="t('trace.filter.eventAll')" value="all" />
        <el-option :label="t('trace.filter.withSteps')" value="steps" />
        <el-option :label="t('trace.type.runtimeLoop')" value="runtime_loop" />
        <el-option :label="t('trace.label.scheduler')" value="scheduler" />
        <el-option :label="t('trace.label.planner')" value="planner" />
      </el-select>
      <el-select :model-value="statusFilter" class="toolbar-select" :placeholder="t('trace.nav.status')" @update:model-value="emit('update:statusFilter', $event)">
        <el-option :label="t('trace.filter.statusAll')" value="all" />
        <el-option :label="t('trace.filter.statusOk')" value="ok" />
        <el-option :label="t('trace.status.failed')" value="error" />
        <el-option :label="t('trace.filter.statusPartial')" value="partial" />
      </el-select>
    </div>

    <el-alert v-if="unlinkedCount" class="trace-alert" type="warning" :closable="false" show-icon :title="t('trace.unlinkedAlert', { count: unlinkedCount })" />
    <AsyncState :loading="loading" :error="loadError" :show-retry="false">
      <div v-if="groups.length" class="run-list">
        <button v-for="group in groups" :key="group.requestId" type="button" class="run-card" :class="{ active: selectedRequestId === group.requestId }" @click="emit('select', group.requestId)">
          <div class="run-main">
            <div class="run-title">
              <span class="request-id">{{ t('trace.runRecord') }}</span>
              <el-tag size="small" :type="statusTagType(group.status)" effect="light">{{ statusLabel(group.status) }}</el-tag>
            </div>
            <p>{{ group.summary }}</p>
            <div class="run-meta">
              <span>{{ formatTime(group.lastTimestamp) }}</span>
              <span>{{ t('trace.run.events', { count: group.entries.length }) }}</span>
              <span>{{ t('trace.run.steps', { count: group.stepChain.length }) }}</span>
              <span v-if="group.ownerRoles.length">{{ group.ownerRoles.join(' / ') }}</span>
            </div>
          </div>
          <div class="run-counts">
            <strong>{{ group.steps }}</strong><span>{{ t('trace.label.steps') }}</span>
            <strong>{{ group.runtimeLoop }}</strong><span>{{ t('trace.label.runtimeLoop') }}</span>
          </div>
        </button>
      </div>
      <el-empty v-else :description="t('trace.traces.empty')" :image-size="64" />
    </AsyncState>
  </div>
</template>

<script setup lang="ts">
import { ElAlert, ElEmpty, ElInput, ElOption, ElSelect, ElTag } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/tag/style/css'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { t } from '@/i18n'
import type { StatusFilter, TagType, TraceFilter, TraceGroup } from '../agentTraceProjection'

const props = defineProps<{
  activeFilterLabel: string
  unlinkedCount: number
  loading: boolean
  loadError: string | null
  groups: TraceGroup[]
  selectedRequestId: string | null
  traceSearch: string
  traceFilter: TraceFilter
  statusFilter: StatusFilter
  statusTagType: (status?: string | null) => TagType
  statusLabel: (status?: string | null) => string
  formatTime: (timestamp?: string) => string
}>()
const emit = defineEmits<{
  'update:traceSearch': [value: string]
  'update:traceFilter': [value: TraceFilter]
  'update:statusFilter': [value: StatusFilter]
  select: [requestId: string]
}>()
const {
  activeFilterLabel, unlinkedCount, loading, loadError, groups, selectedRequestId,
  traceSearch, traceFilter, statusFilter, statusTagType, statusLabel, formatTime,
} = props
</script>

<style scoped src="./AgentTracePanel.css"></style>
