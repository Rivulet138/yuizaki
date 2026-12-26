<template>
  <aside class="schedule-panel panel-card">
    <div class="section-header">
      <div>
        <h3>{{ t('trace.schedules.title') }}</h3>
      </div>
    </div>

    <AsyncState :loading="loading" :error="loadError" :show-retry="false">
      <div v-if="schedules.length" class="schedule-list">
        <article v-for="task in schedules" :key="task.id" class="schedule-card">
          <div class="schedule-topline">
            <strong>{{ task.name }}</strong>
            <el-switch :model-value="task.enabled" size="small" :disabled="isBusy(task.id)" @change="emit('toggle', task.id, Boolean($event))" />
          </div>
          <p>{{ task.prompt }}</p>
          <div class="tag-row">
            <el-tag size="small" type="info" effect="light">{{ modeLabel(task.mode) }}</el-tag>
            <el-tag size="small" :type="statusTagType(task.last_status || 'pending')" effect="light">{{ statusLabel(task.last_status) }}</el-tag>
            <el-tag v-if="task.owner_agent_role" size="small" type="danger" effect="plain">{{ task.owner_agent_role }}</el-tag>
            <el-tag v-if="task.last_run_id" size="small" type="primary" effect="plain">{{ t('trace.runTag', { id: task.last_run_id }) }}</el-tag>
            <el-tag v-if="task.last_job_id" size="small" type="info" effect="plain">{{ t('trace.jobTag', { id: task.last_job_id }) }}</el-tag>
            <el-tag v-if="task.last_request_id" size="small" type="success" effect="plain">{{ task.last_request_id }}</el-tag>
          </div>
          <div class="schedule-times">
            <span>{{ t('trace.schedules.nextRun', { time: formatDateTime(task.next_run_at) }) }}</span>
            <span>{{ t('trace.schedules.lastRun', { time: formatDateTime(task.last_run_at) }) }}</span>
          </div>
          <div v-if="task.route_reason" class="route-note">{{ task.route_reason }}</div>
          <div v-if="task.last_run_summary" class="summary-note">{{ task.last_run_summary }}</div>
          <div class="schedule-actions">
            <el-button size="small" :type="isRetryable(task.last_status) ? 'warning' : 'primary'" plain :loading="runningIds.has(task.id)" :disabled="isBusy(task.id)" @click="emit('run-now', task.id)">{{ isRetryable(task.last_status) ? t('trace.jobs.retry') : t('trace.schedules.enqueue') }}</el-button>
            <el-button v-if="isActive(task.last_status)" size="small" type="warning" plain :loading="cancellingIds.has(task.id)" :disabled="isBusy(task.id)" @click="emit('cancel', task.id)">{{ t('trace.jobs.stop') }}</el-button>
            <el-button size="small" type="danger" plain :loading="removingIds.has(task.id)" :disabled="isBusy(task.id)" @click="emit('remove', task.id)">{{ t('trace.schedules.delete') }}</el-button>
          </div>
        </article>
      </div>
      <el-empty v-else :description="t('trace.schedules.empty')" :image-size="56" />
    </AsyncState>

    <div class="create-task-box">
      <el-alert v-if="mutationError" class="mutation-alert" type="error" :title="mutationError" show-icon :closable="false" />
      <el-form label-position="top" size="small" @submit.prevent>
        <el-form-item :label="t('trace.schedules.nameLabel')">
          <el-input v-model="scheduleForm.name" :placeholder="t('trace.schedules.namePlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('trace.schedules.promptLabel')">
          <el-input v-model="scheduleForm.prompt" type="textarea" :rows="3" :placeholder="t('trace.schedules.promptPlaceholder')" resize="none" />
        </el-form-item>
        <div class="create-controls">
          <el-input-number v-model="scheduleForm.run_after_seconds" :min="5" :max="86400" size="small" />
          <el-input-number v-model="scheduleForm.interval_seconds" :min="30" :max="86400" size="small" />
        </div>
        <div class="create-actions">
          <el-button type="primary" size="small" :loading="createOnceLoading" :disabled="!scheduleForm.prompt.trim() || createLoading" @click="emit('create-once')">{{ t('trace.schedules.createOnce') }}</el-button>
          <el-button type="success" size="small" :loading="createIntervalLoading" :disabled="!scheduleForm.prompt.trim() || createLoading" @click="emit('create-interval')">{{ t('trace.schedules.createInterval') }}</el-button>
        </div>
      </el-form>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { ElAlert, ElButton, ElEmpty, ElForm, ElFormItem, ElInput, ElInputNumber, ElSwitch, ElTag } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/form-item/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/input-number/style/css'
import 'element-plus/es/components/switch/style/css'
import 'element-plus/es/components/tag/style/css'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { toRefs } from 'vue'
import { t } from '@/i18n'
import type { ScheduleTask } from '@/../shared/agent'
import type { TagType } from '../agentTraceProjection'

interface ScheduleForm {
  name: string
  prompt: string
  run_after_seconds: number
  interval_seconds: number
}

const props = defineProps<{
  schedules: ScheduleTask[]
  loading: boolean
  loadError: string | null
  scheduleForm: ScheduleForm
  mutationError: string | null
  createOnceLoading: boolean
  createIntervalLoading: boolean
  createLoading: boolean
  removingIds: Set<string>
  runningIds: Set<string>
  cancellingIds: Set<string>
  isBusy: (taskId: string) => boolean
  isActive: (status?: string | null) => boolean
  isRetryable: (status?: string | null) => boolean
  modeLabel: (mode?: string | null) => string
  statusLabel: (status?: string | null) => string
  statusTagType: (status?: string | null) => TagType
  formatDateTime: (value?: ScheduleTask['next_run_at']) => string
}>()
const emit = defineEmits<{
  toggle: [taskId: string, enabled: boolean]
  'run-now': [taskId: string]
  cancel: [taskId: string]
  remove: [taskId: string]
  'create-once': []
  'create-interval': []
}>()
const {
  schedules, loading, loadError, scheduleForm, mutationError,
  createOnceLoading, createIntervalLoading, createLoading,
  removingIds, runningIds, cancellingIds, isBusy, isActive, isRetryable,
  modeLabel, statusLabel, statusTagType, formatDateTime,
} = toRefs(props)
</script>

<style scoped src="./AgentTracePanel.css"></style>
