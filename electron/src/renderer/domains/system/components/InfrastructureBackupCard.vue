<template>
  <el-card class="panel-card backup-card" shadow="never">
    <template #header>
      <div class="card-head">
        <div>
          <strong>{{ t('infrastructure.backupRestore', { count: backupTargets.length }) }}</strong>
        </div>
        <div class="action-row">
          <el-button size="small" type="primary" :loading="createBackupRequest.loading" @click="createAndSelectBackup">{{ t('infrastructure.createBackup') }}</el-button>
        </div>
      </div>
    </template>
    <el-alert
      v-if="createBackupRequest.error"
      class="backup-error"
      :title="createBackupRequest.error"
      type="error"
      show-icon
      :closable="false"
    />
    <el-alert v-if="backupSource === 'configured_offline'" :title="t('infrastructure.backupOfflineSources')" type="warning" show-icon :closable="false" />
    <AsyncState :loading="backupTargetsRequest.loading" :error="backupTargetsRequest.error" :show-retry="false">
      <div v-if="backupResult" class="backup-success">
        <strong>{{ t('infrastructure.backupCreated') }}</strong>
        <span>{{ backupResult }}</span>
      </div>
      <div class="restore-panel">
        <div class="restore-fields">
          <el-input v-model="restoreBackupDir" size="small" :placeholder="t('infrastructure.backupPathPlaceholder')" :disabled="restoreMode === 'apply' || restoreMode === 'confirm'" />
          <el-button size="small" plain :disabled="!restoreBackupDir.trim() || restoreMode !== null" :loading="restoreMode === 'preview'" @click="previewRestore">{{ t('infrastructure.previewRestore') }}</el-button>
          <el-button size="small" type="danger" plain :disabled="!canConfirmRestore || restoreMode !== null" :loading="restoreMode === 'apply'" @click="confirmRestore">{{ t('infrastructure.confirmRestore') }}</el-button>
        </div>
        <el-alert
          class="restore-warning"
          :title="t('infrastructure.restoreWarning')"
          type="warning"
          show-icon
          :closable="false"
        />
        <el-alert v-if="restoreBackupRequest.error" class="backup-error" :title="restoreBackupRequest.error" type="error" show-icon :closable="false" />
        <div v-if="restorePreview" class="restore-summary">
          <div class="restore-summary-head">
            <strong>{{ restorePreview.dryRun ? t('infrastructure.restorePreview') : t('infrastructure.restoreResult') }}</strong>
            <el-tag size="small" :type="restorePreview.dryRun ? 'warning' : 'success'">{{ restorePreview.dryRun ? t('infrastructure.notWritten') : t('infrastructure.executed') }}</el-tag>
          </div>
          <p v-if="restorePreview.dryRun && !restorePreview.planId" role="status">{{ 'Execution verification is unavailable for this preview. Update the service and preview again.' }}</p>
          <p><code>{{ restorePreview.backupDir }}</code><br /><small>Plan: {{ restorePreview.planId }}</small></p>
          <div v-if="restorePreview.summary" class="restore-impact-grid">
            <div><span>{{ t('infrastructure.targets') }}</span><strong>{{ restorePreview.summary.totalTargets }}</strong></div>
            <div><span>{{ restorePreview.dryRun ? t('infrastructure.willRestore') : t('infrastructure.restored') }}</span><strong>{{ restorePreview.summary.restoreCount }}</strong></div>
            <div><span>{{ restorePreview.dryRun ? t('infrastructure.willOverwrite') : t('infrastructure.overwritten') }}</span><strong>{{ restorePreview.summary.overwriteCount }}</strong></div>
            <div><span>{{ t('infrastructure.skipped') }}</span><strong>{{ restorePreview.summary.skippedCount }}</strong></div>
            <div><span>{{ t('infrastructure.currentMissing') }}</span><strong>{{ restorePreview.summary.missingCurrentCount }}</strong></div>
          </div>
          <div v-if="restoreEffectEntries.length" class="restore-effects">
            <div class="restore-effects-title">{{ t('infrastructure.subsystemEffects') }}</div>
            <div class="restore-effects-list">
              <div v-for="effect in restoreEffectEntries" :key="effect.key" class="restore-effect-item">
                <span>{{ effect.label }}</span>
                <el-tag size="small" :type="restoreEffectTagType(effect.status)">{{ restoreEffectLabel(effect.status) }}</el-tag>
              </div>
            </div>
          </div>
          <div class="restore-plan-list">
            <article v-for="item in restorePreview.restorePlan" :key="item.path" class="restore-plan-item" :class="{ skipped: item.skippedReason, restored: item.restored }">
              <div>
                <strong>{{ targetLabel(item.path) }}</strong>
                <span :title="item.path">{{ item.path }}</span>
              </div>
              <el-tag size="small" :type="restorePlanTagType(item)">{{ restorePlanLabel(item) }}</el-tag>
            </article>
          </div>
        </div>
      </div>
      <div v-if="backupTargets.length" class="target-list">
        <div v-for="target in backupTargets" :key="target.path" class="target-item">
          <div>
            <strong>{{ targetLabel(target.path) }}</strong>
            <span :title="target.path">{{ target.path }}</span>
          </div>
          <el-tag size="small" :type="target.exists ? 'success' : 'warning'">{{ target.exists ? targetTypeLabel(target.type) : t('infrastructure.notGenerated') }}</el-tag>
        </div>
      </div>
      <el-empty v-else :description="t('infrastructure.noBackupTargets')" :image-size="64" />
    </AsyncState>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElAlert, ElButton, ElCard, ElEmpty, ElInput, ElMessage, ElMessageBox, ElTag } from 'element-plus'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { t } from '@/i18n'
import type { useSystemDomain } from '../composables/useSystemDomain'
import type { BackupRestoreEffectStatus, BackupRestorePlanItem, BackupRestoreResponse, BackupTarget } from '../../../../shared/agent'

const props = defineProps<{
  domain: Pick<ReturnType<typeof useSystemDomain>,
    'backupTargets' | 'backupSource' | 'backupResult' | 'backupTargetsRequest' |
    'createBackupRequest' | 'restoreBackupRequest' | 'createBackup' | 'restoreBackup'>
}>()

const {
  backupTargets,
  backupSource,
  backupResult,
  backupTargetsRequest,
  createBackupRequest,
  restoreBackupRequest,
  createBackup,
  restoreBackup,
} = props.domain

const restoreBackupDir = ref('')
const restorePreview = ref<BackupRestoreResponse | null>(null)
const restorePreviewInput = ref('')
const restoreMode = ref<'preview' | 'confirm' | 'apply' | null>(null)
let restoreSequence = 0
const invalidateRestorePreview = () => {
  restoreSequence += 1
  restorePreview.value = null
  restorePreviewInput.value = ''
  restoreBackupRequest.reset()
}
watch(restoreBackupDir, invalidateRestorePreview, { flush: 'sync' })

const canConfirmRestore = computed(() => Boolean(restoreBackupDir.value.trim() === restorePreviewInput.value && restorePreview.value?.planId && restorePreview.value.ok && restorePreview.value.dryRun && restorePreview.value.restorePlan.some((item) => !item.skippedReason && item.backedUpAtSnapshot)))
const restoreEffectEntries = computed(() => {
  const effects = restorePreview.value?.effects
  if (!effects) return []
  return [
    { key: 'database', label: t('infrastructure.chatDatabase'), status: effects.database },
    { key: 'memoryIndex', label: t('infrastructure.memoryIndex'), status: effects.memoryIndex },
    { key: 'settings', label: t('infrastructure.settings'), status: effects.settings },
    { key: 'governance', label: t('infrastructure.governance'), status: effects.governance },
    { key: 'audioCache', label: t('infrastructure.audioCache'), status: effects.audioCache },
    { key: 'petState', label: t('infrastructure.petState'), status: effects.petState },
    { key: 'plugins', label: t('infrastructure.pluginDir'), status: effects.plugins },
  ]
})

const createAndSelectBackup = async () => {
  await createBackup()
  if (backupResult.value) {
    restoreBackupDir.value = backupResult.value
    restorePreview.value = null
  }
}

const previewRestore = async () => {
  const backupDir = restoreBackupDir.value.trim()
  if (!backupDir || restoreMode.value) return
  invalidateRestorePreview()
  const sequence = restoreSequence
  restoreMode.value = 'preview'
  try {
    const result = await restoreBackup(backupDir, true)
    if (result?.ok && result.dryRun && sequence === restoreSequence && backupDir === restoreBackupDir.value.trim()) {
      restorePreviewInput.value = backupDir
      restorePreview.value = result
      ElMessage.success(t('infrastructure.restorePreviewCreated'))
    }
  } finally {
    restoreMode.value = null
  }
}

const confirmRestore = async () => {
  const plan = restorePreview.value
  if (!plan || !canConfirmRestore.value || restoreMode.value) return
  const sequence = restoreSequence
  restoreMode.value = 'confirm'
  try {
    await ElMessageBox.confirm(t('infrastructure.restoreConfirmText'), t('infrastructure.restoreConfirmTitle'), {
      confirmButtonText: t('infrastructure.restoreBackup'),
      cancelButtonText: t('common.cancel'),
      type: 'warning',
    })
  } catch {
    restoreMode.value = null
    return
  }
  if (sequence !== restoreSequence || restorePreview.value !== plan || !canConfirmRestore.value) {
    restoreMode.value = null
    return
  }
  restoreMode.value = 'apply'
  try {
    const result = await restoreBackup(plan.backupDir, false, plan.planId)
    if (result?.ok && !result.dryRun && result.planId === plan.planId && result.backupDir === plan.backupDir) {
      restorePreview.value = result
      ElMessage.success(t('infrastructure.backupRestored'))
    } else {
      restoreSequence += 1
      restorePreview.value = null
      restorePreviewInput.value = ''
    }
  } finally {
    restoreMode.value = null
  }
}

const targetLabel = (targetPath: string) => {
  const normalized = targetPath.replace(/\\/g, '/')
  const name = normalized.split('/').filter(Boolean).pop()
  return name || targetPath
}

const targetTypeLabel = (type: BackupTarget['type']) => (type === 'directory' ? t('infrastructure.directory') : t('infrastructure.file'))

const restorePlanLabel = (item: BackupRestorePlanItem) => {
  if (item.restored) return t('infrastructure.restored')
  if (item.skippedReason) return item.skippedReason
  if (!item.backedUpAtSnapshot) return t('infrastructure.snapshotMissing')
  return t('infrastructure.willRestore')
}

const restorePlanTagType = (item: BackupRestorePlanItem): 'success' | 'warning' | 'info' => {
  if (item.restored) return 'success'
  if (item.skippedReason || !item.backedUpAtSnapshot) return 'info'
  return 'warning'
}

const restoreEffectLabel = (status: BackupRestoreEffectStatus) => {
  const labels: Record<BackupRestoreEffectStatus, string> = {
    will_restore: t('infrastructure.willRestore'),
    restored: t('infrastructure.restored'),
    rebuild_required: t('infrastructure.rebuildRequired'),
    unchanged: t('infrastructure.unchanged'),
    skipped: t('infrastructure.alreadySkipped'),
  }
  return labels[status]
}

const restoreEffectTagType = (status: BackupRestoreEffectStatus): 'success' | 'warning' | 'info' => {
  if (status === 'restored') return 'success'
  if (status === 'will_restore' || status === 'rebuild_required') return 'warning'
  return 'info'
}

onBeforeUnmount(invalidateRestorePreview)
</script>

<style scoped>
.target-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.target-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
}

.target-item > div {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}

.target-item strong {
  color: var(--yui-text);
}

.target-item span {
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.5;
}

.target-item {
  justify-content: space-between;
}

.backup-success {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 12px;
  padding: 12px;
  border: 1px solid rgba(34, 197, 94, 0.24);
  border-radius: var(--yui-radius-card);
  background: var(--yui-success-soft);
  color: #166534;
}

.backup-error {
  margin-bottom: 12px;
  border-radius: 14px;
}

.backup-success span {
  word-break: break-all;
  font-size: 12px;
}

.restore-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 12px;
  padding: 12px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
}

.restore-fields,
.restore-summary-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.restore-fields :deep(.el-input) {
  min-width: 0;
  flex: 1;
}

.restore-warning {
  border-radius: var(--yui-radius-card);
}

.restore-summary {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.restore-summary-head {
  justify-content: space-between;
}

.restore-impact-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(92px, 1fr));
  gap: 8px;
}

.restore-impact-grid > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
  padding: 9px 10px;
  border: 1px solid var(--yui-border);
  border-radius: 8px;
  background: var(--yui-surface);
}

.restore-impact-grid span,
.restore-effects-title {
  color: var(--yui-muted);
  font-size: 11px;
}

.restore-impact-grid strong {
  color: var(--yui-text);
  font-size: 17px;
}

.restore-effects {
  display: grid;
  gap: 7px;
}

.restore-effects-title {
  font-weight: 700;
}

.restore-effects-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 7px;
}

.restore-effect-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  padding: 7px 9px;
  border: 1px solid var(--yui-border);
  border-radius: 8px;
  background: var(--yui-surface);
}

.restore-effect-item > span {
  overflow: hidden;
  color: var(--yui-text);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.restore-plan-list {
  display: flex;
  max-height: 260px;
  flex-direction: column;
  gap: 8px;
  overflow: auto;
}

.restore-plan-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface);
}

.restore-plan-item.restored {
  border-color: rgba(34, 197, 94, 0.24);
  background: var(--yui-success-soft);
}

.restore-plan-item.skipped {
  opacity: 0.72;
}

.restore-plan-item > div {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}

.restore-plan-item strong {
  color: var(--yui-text);
}

.restore-plan-item span {
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.target-item span {
  display: -webkit-box;
  overflow: hidden;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

@media (max-width: 760px) {
  .restore-fields,
  .restore-summary-head,
  .restore-plan-item {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
