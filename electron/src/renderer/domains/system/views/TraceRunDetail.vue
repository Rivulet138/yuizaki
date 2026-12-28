<template>
          <aside class="trace-detail">
            <template v-if="selectedTrace">
              <div class="detail-heading">
                <h3>{{ t('trace.detail.title') }}</h3>
                <p>{{ selectedTrace.summary }}</p>
              </div>

              <div class="detail-grid">
                <div><span>{{ t('trace.label.planner') }}</span><strong>{{ selectedTrace.planner }}</strong></div>
                <div><span>{{ t('trace.label.steps') }}</span><strong>{{ selectedTrace.steps }}</strong></div>
                <div><span>{{ t('trace.label.scheduler') }}</span><strong>{{ selectedTrace.scheduler }}</strong></div>
                <div><span>{{ t('trace.label.runtimeLoop') }}</span><strong>{{ selectedTrace.runtimeLoop }}</strong></div>
              </div>

              <details v-if="selectedTrace.operationId || selectedTrace.conversationId || selectedTrace.turnId || selectedTrace.runId" class="detail-identity-details">
                <summary>{{ t('trace.detail.showIds') }}</summary>
                <div class="detail-identity">
                  <span v-if="selectedTrace.operationId">{{ t('trace.detail.operation', { id: selectedTrace.operationId }) }}</span>
                  <span v-if="selectedTrace.conversationId">{{ t('trace.detail.conversation', { id: selectedTrace.conversationId }) }}</span>
                  <span v-if="selectedTrace.turnId">{{ t('trace.detail.turn', { id: selectedTrace.turnId }) }}</span>
                  <span v-if="selectedTrace.runId">{{ t('trace.runTag', { id: selectedTrace.runId }) }}</span>
                </div>
              </details>

              <div v-if="selectedTrace.stepChain.length" class="detail-section">
                <div class="detail-section-title">{{ t('trace.detail.stepChain') }}</div>
                <div class="step-chain">
                  <article v-for="step in selectedTrace.stepChain" :key="step.step_id" class="step-node" :class="`status-${normalizeStatus(step.status)}`">
                    <div class="step-index">{{ step.step_id }}</div>
                    <div class="step-body">
                      <div class="step-title">
                        <strong>{{ step.title }}</strong>
                        <el-tag size="small" :type="statusTagType(step.status)" effect="light">{{ statusLabel(step.status) }}</el-tag>
                      </div>
                      <p v-if="step.description">{{ step.description }}</p>
                      <div class="tag-row">
                        <el-tag v-if="step.owner_agent_role" size="small" type="danger" effect="plain">{{ step.owner_agent_role }}</el-tag>
                        <el-tag v-if="step.capability_type || step.capability_kind" size="small" type="warning" effect="plain">{{ step.capability_type || t('trace.detail.capability') }} / {{ step.capability_kind || t('trace.detail.unknown') }}</el-tag>
                        <el-tag v-for="dep in step.depends_on" :key="dep" size="small" type="info" effect="plain">{{ t('trace.detail.dependsOn', { dep }) }}</el-tag>
                      </div>
                      <div v-if="step.condition" class="route-note">{{ formatStepCondition(step) }}</div>
                      <div v-if="step.tool" class="tool-box">
                        <span>{{ t('trace.detail.tool') }}</span>
                        <strong>{{ step.tool }}</strong>
                        <code>{{ formatArgs(step.args) }}</code>
                      </div>
                      <details v-if="step.error" class="step-error">
                        <summary>{{ t('trace.detail.errorDetails') }}</summary>
                        <p>{{ redactDiagnosticText(step.error) }}</p>
                      </details>
                      <div v-if="step.reply_preview" class="reply-preview">{{ step.reply_preview }}</div>
                    </div>
                  </article>
                </div>
              </div>

              <div v-if="selectedTrace.runtimeLoopEntries.length" class="detail-section">
                <div class="detail-section-title">{{ t('trace.type.runtimeLoop') }}</div>
                <div class="loop-log-list">
                  <article v-for="(entry, index) in selectedTrace.runtimeLoopEntries" :key="`loop-${index}`" class="loop-log-card">
                    <div class="log-card-title">
                      <el-tag size="small" type="info" effect="light">{{ stageLabel(entry.stage) || entry.traceType }}</el-tag>
                      <el-tag v-if="entry.agent_role" size="small" type="danger" effect="plain">{{ entry.agent_role }}</el-tag>
                      <span>{{ formatTime(entry.timestamp) }}</span>
                    </div>
                    <p>{{ entry.summary || entry.task_name || entry.goal || '-' }}</p>
                    <div v-if="entry.intent || entry.urgency || entry.autonomy_mode" class="tag-row">
                      <el-tag v-if="entry.intent" size="small" type="success" effect="plain">{{ t('trace.detail.intent', { value: entry.intent }) }}</el-tag>
                      <el-tag v-if="entry.urgency" size="small" type="info" effect="plain">{{ t('trace.detail.urgency', { value: entry.urgency }) }}</el-tag>
                      <el-tag v-if="entry.autonomy_mode" size="small" type="warning" effect="plain">{{ t('trace.detail.mode', { value: entry.autonomy_mode }) }}</el-tag>
                    </div>
                    <div v-if="entry.top_route_reason" class="route-note">{{ entry.top_route_reason }}</div>
                  </article>
                </div>
              </div>

              <div v-if="selectedTrace.schedulerEntries.length" class="detail-section">
                <div class="detail-section-title">{{ t('trace.detail.schedulerRuns') }}</div>
                <div class="loop-log-list amber">
                  <article v-for="(entry, index) in selectedTrace.schedulerEntries" :key="`scheduler-${index}`" class="loop-log-card">
                    <div class="log-card-title">
                      <el-tag size="small" type="info" effect="light">{{ entry.mode || 'schedule' }}</el-tag>
                      <el-tag size="small" :type="statusTagType(entry.status)" effect="light">{{ statusLabel(entry.status) }}</el-tag>
                      <span>{{ formatTime(entry.timestamp) }}</span>
                    </div>
                    <p>{{ entry.task_name || '-' }}</p>
                    <div v-if="entry.run_id || entry.job_id" class="tag-row">
                      <el-tag v-if="entry.run_id" size="small" type="primary" effect="plain">{{ t('trace.runTag', { id: entry.run_id }) }}</el-tag>
                      <el-tag v-if="entry.job_id" size="small" type="info" effect="plain">{{ t('trace.jobTag', { id: entry.job_id }) }}</el-tag>
                    </div>
                    <div v-if="entry.summary" class="summary-note">{{ entry.summary }}</div>
                    <div v-if="entry.route_reason" class="route-note">{{ entry.route_reason }}</div>
                  </article>
                </div>
              </div>

              <details class="detail-section detail-section--raw">
                <summary class="detail-section-title">{{ t('trace.detail.rawEvents') }}</summary>
                <div class="raw-events">
                  <div v-for="(entry, index) in selectedTrace.entries" :key="index" class="raw-line">
                    <span>{{ formatTime(entry.timestamp) }}</span>
                    <strong>{{ traceTypeLabel(entry.traceType) }}</strong>
                    <em>{{ [entry.kind, entry.status, entry.stage].filter(Boolean).join(' · ') || '-' }}</em>
                    <code>{{ entry.task_name || entry.goal || entry.summary || '' }}</code>
                  </div>
                </div>
              </details>
            </template>
            <el-empty v-else :description="t('trace.detail.empty')" :image-size="64" />
          </aside>
</template>

<script setup lang="ts">
import { ElEmpty, ElTag } from 'element-plus'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/tag/style/css'
import { t } from '@/i18n'
import { redactDiagnosticText } from '@/app/runtime/companionDiagnosticExport'
import type { TraceGroup, TagType } from '../agentTraceProjection'

const props = defineProps<{
  selectedTrace: TraceGroup | null
  normalizeStatus: (status?: string | null) => string
  statusTagType: (status?: string | null) => TagType
  statusLabel: (status?: string | null) => string
  formatStepCondition: (step: TraceGroup['stepChain'][number]) => string
  formatArgs: (args?: Record<string, unknown> | null) => string
  stageLabel: (stage?: string | null) => string
  formatTime: (timestamp?: string) => string
  traceTypeLabel: (type?: string | null) => string
}>()
const {
  selectedTrace,
  normalizeStatus,
  statusTagType,
  statusLabel,
  formatStepCondition,
  formatArgs,
  stageLabel,
  formatTime,
  traceTypeLabel,
} = props
</script>

<style scoped src="./AgentTracePanel.css"></style>
