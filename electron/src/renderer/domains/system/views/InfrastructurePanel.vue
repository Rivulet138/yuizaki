<template>
  <PanelShell :title="t('infrastructure.title')" tone="admin">
    <div class="infra-console">
      <section class="infra-hero">
          <div class="hero-copy">
          <strong>{{ t('infrastructure.title') }}</strong>
          <span>{{ serviceStatusLabel }}，{{ envStatusLabel }}</span>
        </div>
        <div class="hero-actions">
          <el-button type="primary" :loading="refreshing" @click="refreshAll">{{ t('infrastructure.refresh') }}</el-button>
          <el-button plain :loading="runtimeDiagnosticExporting" @click="downloadRuntimeDiagnostic">
            <el-icon><Download /></el-icon>
            {{ t('infrastructure.exportDiagnostic') }}
          </el-button>
        </div>
      </section>

      <section class="infra-grid">
        <el-card class="panel-card status-card" shadow="never">
          <template #header>
            <div class="card-head">
              <div>
                <strong>{{ t('infrastructure.status') }}</strong>
              </div>
              <el-tag :type="serviceStatusTagType">{{ serviceStatusLabel }}</el-tag>
            </div>
          </template>
          <AsyncState :loading="diagnosticsRequest.loading" :error="diagnosticsRequest.error" :show-retry="false">
            <div v-if="diagnostics" class="service-list">
              <article v-for="item in serviceCards" :key="item.label" class="service-item" :class="item.tone">
                <div class="service-dot"></div>
                <div>
                  <strong>{{ item.label }}</strong>
                  <span>{{ item.detail }}</span>
                </div>
                <el-tag size="small" :type="item.ok ? 'success' : 'danger'">{{ item.ok ? t('infrastructure.normal') : t('infrastructure.error') }}</el-tag>
              </article>
            </div>
            <el-empty v-else :description="t('infrastructure.noSnapshot')" :image-size="64" />
          </AsyncState>
        </el-card>

        <el-card class="panel-card env-card" shadow="never">
          <template #header>
            <div class="card-head">
              <div>
                <strong>{{ t('infrastructure.dependencies') }}</strong>
              </div>
            </div>
          </template>
          <AsyncState :loading="diagnosticsRequest.loading" :error="diagnosticsRequest.error" :show-retry="false">
            <div v-if="diagnostics" class="env-list">
              <div v-for="item in envChecks" :key="item.label" class="env-item">
                <span>{{ item.label }}</span>
                <strong>{{ item.value }}</strong>
                <el-tag size="small" :type="item.ok ? 'success' : 'danger'">{{ item.ok ? t('infrastructure.exists') : t('infrastructure.missing') }}</el-tag>
              </div>
            </div>
            <el-empty v-if="!diagnostics" :description="t('infrastructure.waitingSnapshot')" :image-size="64" />
          </AsyncState>
        </el-card>

        <InfrastructureRuntimeCard :runtime="runtime" />

        <el-card class="panel-card api-gap-card" shadow="never">
          <template #header>
            <div class="card-head">
              <div>
                <strong>{{ t('infrastructure.advanced') }}</strong>
              </div>
              <div class="action-row">
                <el-button plain size="small" :loading="apiGapLoading" :disabled="statsUpdating" @click="loadApiGaps">{{ t('infrastructure.readSnapshot') }}</el-button>
                <el-button plain size="small" :loading="statsUpdating" :disabled="apiGapLoading" @click="updateStats">{{ t('infrastructure.updateStats') }}</el-button>
              </div>
            </div>
          </template>
          <el-alert v-if="apiGapError" :title="apiGapError" type="error" show-icon :closable="false" />
          <el-skeleton v-if="apiGapLoading" :rows="4" animated />
          <el-collapse v-else-if="apiGapLoaded" v-model="apiCollapseNames" class="api-collapse">
            <el-collapse-item :title="t('infrastructure.details')" name="api-snapshots">
              <div class="api-grid">
                <article>
                  <strong>system/status</strong>
                  <pre>{{ JSON.stringify(systemStatus, null, 2) }}</pre>
                </article>
                <article>
                  <strong>database/stats</strong>
                  <pre>{{ JSON.stringify(databaseStats, null, 2) }}</pre>
                </article>
                <article>
                  <strong>statistics</strong>
                  <pre>{{ JSON.stringify(statistics, null, 2) }}</pre>
                </article>
                <article>
                  <strong>/v1/models</strong>
                  <pre>{{ JSON.stringify(models, null, 2) }}</pre>
                </article>
                <article>
                  <strong>effective-preset(default)</strong>
                  <pre>{{ JSON.stringify(effectivePreset, null, 2) }}</pre>
                </article>
              </div>
            </el-collapse-item>
          </el-collapse>
          <el-empty v-else :description="t('infrastructure.noApiSnapshot')" :image-size="56" />
          <div class="action-row">
            <el-button type="primary" plain :loading="exportingKind === 'json'" @click="downloadExport('json')">{{ t('infrastructure.exportData') }}</el-button>
            <el-button type="primary" plain :loading="exportingKind === 'csv'" @click="downloadExport('csv')">{{ t('infrastructure.exportTable') }}</el-button>
          </div>
        </el-card>
      </section>

      <section class="infra-grid lower-grid">
        <InfrastructureBackupCard :domain="domain" />

        <el-card class="panel-card exception-card" shadow="never">
          <template #header>
            <div class="card-head">
              <div>
                <strong>{{ t('infrastructure.runtimeException', { status: exceptionStatusLabel }) }}</strong>
              </div>
              <el-tag :type="exceptionTagType">{{ exceptionTagLabel }}</el-tag>
            </div>
          </template>
          <AsyncState :loading="diagnosticsRequest.loading" :error="diagnosticsRequest.error" :show-retry="false">
            <div v-if="diagnostics && runtimeExceptions.length" class="exception-list">
              <article v-for="item in runtimeExceptions.slice(0, 6)" :key="`${item.timestamp}-${item.type}`" class="exception-item">
                <div>
                  <strong>{{ item.type }}</strong>
                  <span>{{ item.timestamp }}</span>
                </div>
                <p>{{ item.detail }}</p>
              </article>
            </div>
            <el-empty v-else-if="diagnostics" :description="t('infrastructure.noRuntimeException')" :image-size="64" />
            <el-empty v-else :description="t('infrastructure.waitingSnapshot')" :image-size="64" />
          </AsyncState>
        </el-card>
      </section>

      <InfrastructureLogs :domain="domain" @refresh="refreshLogs" @toggle="handleLogsToggle" />
    </div>
    <InfrastructureDeploymentSection />
  </PanelShell>
</template>

<script setup lang="ts">
import { ElAlert, ElEmpty, ElIcon } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/icon/style/css'
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/input/style/css'
import { ElCard } from 'element-plus'
import 'element-plus/es/components/card/style/css'
import { ElTag } from 'element-plus'
import 'element-plus/es/components/tag/style/css'
import { computed, onMounted, ref } from 'vue'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { ElCollapse, ElCollapseItem, ElSkeleton } from 'element-plus'
import 'element-plus/es/components/collapse/style/css'
import 'element-plus/es/components/collapse-item/style/css'
import 'element-plus/es/components/skeleton/style/css'
import { Download } from '@element-plus/icons-vue'
import PanelShell from '@/shared/components/panel/PanelShell.vue'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { t } from '@/i18n'
import InfrastructureBackupCard from '../components/InfrastructureBackupCard.vue'
import InfrastructureDeploymentSection from '../components/InfrastructureDeploymentSection.vue'
import InfrastructureLogs from '../components/InfrastructureLogs.vue'
import InfrastructureRuntimeCard from '../components/InfrastructureRuntimeCard.vue'
import { useInfrastructureApiSnapshots } from '../composables/useInfrastructureApiSnapshots'
import { useInfrastructureDiagnostics } from '../composables/useInfrastructureDiagnostics'
import { useInfrastructureRuntimeResources } from '../composables/useInfrastructureRuntimeResources'
import { useSystemDomain } from '../composables/useSystemDomain'

const domain = useSystemDomain()
const workspaceStore = useWorkspaceStore()
const {
  diagnostics,
  diagnosticsRequest,
  logsRequest,
  backupTargetsRequest,
  loadDiagnostics,
  loadLogs,
  loadBackupTargets,
} = domain
const runtime = useInfrastructureRuntimeResources()

const {
  runtimeExceptions,
  envChecks,
  envStatusLabel,
  serviceCards,
  serviceStatusLabel,
  serviceStatusTagType,
  exceptionStatusLabel,
  exceptionTagLabel,
  exceptionTagType,
  runtimeDiagnosticExporting,
  downloadRuntimeDiagnostic,
} = useInfrastructureDiagnostics(domain)

const {
  systemStatus,
  databaseStats,
  statistics,
  models,
  effectivePreset,
  apiGapError,
  apiGapLoading,
  statsUpdating,
  apiGapLoaded,
  apiCollapseNames,
  exportingKind,
  loadApiGaps,
  downloadExport,
  updateStats,
} = useInfrastructureApiSnapshots(workspaceStore)

const refreshing = computed(() => diagnosticsRequest.loading || logsRequest.loading || backupTargetsRequest.loading)
const logsLoaded = ref(false)

const refreshAll = async () => {
  const requests = [loadDiagnostics(), loadBackupTargets(), runtime.loadRuntimeSnapshot()]
  if (logsLoaded.value) requests.push(loadLogs())
  await Promise.all(requests)
}

const refreshLogs = async () => {
  logsLoaded.value = true
  await loadLogs()
}

const handleLogsToggle = (event: Event) => {
  const details = event.currentTarget as HTMLDetailsElement | null
  if (details?.open && !logsLoaded.value) void refreshLogs()
}

onMounted(() => {
  void refreshAll()
  void refreshLogs()
})
</script>

<style scoped>
.infra-console {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.infra-hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 20px;
  padding: 16px;
  border: 1px solid var(--yui-panel-outline, var(--yui-border));
  border-radius: var(--yui-radius-card);
  background: var(--yui-panel-surface, var(--yui-surface-raised));
  background-clip: padding-box;
  color: var(--yui-text);
  box-shadow: var(--yui-panel-shadow, var(--yui-shadow-card));
}

.infra-hero h2 {
  margin: 8px 0;
  font-size: 30px;
  line-height: 1.08;
  letter-spacing: 0;
}

.infra-hero p {
  max-width: 780px;
  margin: 0;
  color: var(--yui-muted);
  line-height: 1.7;
}

.hero-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px;
  color: var(--yui-muted);
  font-size: 12px;
}

.section-kicker {
  color: var(--yui-accent);
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0;
  text-transform: uppercase;
}

.infra-grid {
  display: grid;
  gap: 14px;
}

.infra-grid {
  grid-template-columns: minmax(0, 1.1fr) minmax(360px, 0.9fr);
}

.lower-grid {
  grid-template-columns: minmax(0, 1fr) minmax(340px, 0.8fr);
}

:where(.infra-console) :deep(.panel-card) {
  border: 1px solid var(--yui-border);
  background: var(--yui-surface-raised);
  box-shadow: var(--yui-shadow-card);
}

:where(.infra-console) :deep(.panel-card) {
  border-radius: var(--yui-radius-card);
}

:where(.infra-console) :deep(.card-head),
:where(.infra-console) :deep(.action-row) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

:where(.infra-console) :deep(.card-head > div:first-child) {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.service-list,
.env-list,
.exception-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.api-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.api-grid pre {
  max-height: 180px;
  overflow: auto;
  padding: 10px;
  border-radius: 10px;
  background: #0f172a;
  color: #e2e8f0;
}

.service-item,
.env-item,
.exception-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
}

.service-item > div:nth-child(2),
.exception-item > div {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}

.service-item strong,
.exception-item strong {
  color: var(--yui-text);
}

.service-item span,
.exception-item span,
.exception-item p,
.root-path {
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.5;
}

.service-dot {
  width: 12px;
  height: 12px;
  border-radius: 999px;
  background: #22c55e;
  box-shadow: 0 0 0 6px rgba(34, 197, 94, 0.12);
}

.service-item.rose .service-dot { background: #ef4444; box-shadow: 0 0 0 6px rgba(239, 68, 68, 0.12); }
.service-item.blue .service-dot { background: #3b82f6; box-shadow: 0 0 0 6px rgba(59, 130, 246, 0.12); }
.service-item.violet .service-dot { background: #8b5cf6; box-shadow: 0 0 0 6px rgba(139, 92, 246, 0.12); }

.env-item {
  justify-content: space-between;
}

.env-item span {
  color: #475569;
  font-weight: 700;
}

.env-item strong {
  flex: 1;
  color: #64748b;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  text-align: right;
}

.root-path {
  margin-top: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.exception-item {
  align-items: flex-start;
  flex-direction: column;
}

.exception-item p {
  margin: 0;
}

:deep(.el-card) {
  border-radius: 0.75rem;
  border: none;
  box-shadow: 0 0 0 1px rgba(243, 244, 246, 0.6);
  background: rgba(255, 255, 255, 0.8);
}

@media (max-width: 1180px) {
  .infra-grid,
  .lower-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 760px) {
  .infra-hero {
    grid-template-columns: 1fr;
  }

  .infra-hero {
    display: flex;
    flex-direction: column;
  }

  .hero-actions,
  :where(.infra-console) :deep(.card-head) {
    align-items: flex-start;
  }

  :where(.infra-console) :deep(.card-head),
  :where(.infra-console) :deep(.action-row) {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
