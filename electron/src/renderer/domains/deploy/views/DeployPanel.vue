<template>
  <div class="deploy-console">
      <section class="deploy-grid">
        <el-card class="panel-card health-card" shadow="never">
          <template #header>
            <div class="card-head">
              <div>
                <strong>{{ t('deploy.backendStatus') }}</strong>
              </div>
              <el-button plain :loading="refreshing" :disabled="startLoading || stopLoading" @click="refreshAll()">{{ t('deploy.refresh') }}</el-button>
            </div>
          </template>
          <div class="signal-row">
            <strong>{{ t('deploy.chatService') }}</strong>
            <el-tag :type="healthTone">{{ health.message }}</el-tag>
          </div>
          <div class="signal-row">
            <strong>{{ t('deploy.desktopService') }}</strong>
            <el-tag :type="control.healthy ? 'success' : systemStore.statusChecked ? 'danger' : 'info'">{{ control.healthy ? t('deploy.normal') : systemStore.statusChecked ? t('deploy.checkFailed') : t('deploy.pending') }}</el-tag>
            <p v-if="systemStore.controlHealthError" role="alert">{{ t('deploy.refreshCheck') }}</p>
          </div>
          <div class="signal-row">
            <strong>{{ t('deploy.dependencies') }}</strong>
            <el-tag :type="dependencyHealth.status === 'healthy' ? 'success' : dependencyHealth.status === 'degraded' || dependencyHealth.status === 'unhealthy' ? 'warning' : 'info'">{{ dependencyHealthLabel(dependencyHealth.status) }}</el-tag>
            <p v-if="dependencyHealth.error" role="alert">{{ t('deploy.refreshCheck') }}</p>
            <ul v-if="dependencyHealth.components.length">
              <li v-for="component in dependencyHealth.components" :key="component.name">
                {{ dependencyName(component.name) }} · {{ dependencyHealthLabel(component.status) }}
              </li>
            </ul>
          </div>
          <div class="signal-row">
            <strong>{{ t('deploy.checkChat') }}</strong>
            <el-tag :type="readiness.error ? 'danger' : !readiness.checked ? 'info' : readiness.ready ? 'success' : 'warning'">{{ readiness.error ? t('deploy.checkFailed') : !readiness.checked ? t('deploy.pending') : readiness.ready ? t('deploy.ready') : t('deploy.notReady') }}</el-tag>
            <el-button plain size="small" :loading="readinessLoading" :disabled="!health.healthy || healthLoading || startLoading || stopLoading" @click="checkReadiness">{{ t('deploy.checkChat') }}</el-button>
            <p v-if="readiness.error" role="alert">{{ t('deploy.retryChatCheck') }}</p>
            <p v-else-if="readiness.checked && !readiness.ready">{{ t('deploy.chatNotReadyHint') }}</p>
          </div>
          <div class="actions">
            <el-button :loading="startLoading" :disabled="!canStartPython || startLoading || stopLoading" @click="startPython">{{ t('deploy.startBackend') }}</el-button>
            <el-button v-if="startLoading" :loading="cancelLoading" @click="cancelStart">{{ t('onboarding.backend.cancelStart') }}</el-button>
            <el-button :loading="stopLoading" :disabled="!hasElectronPythonControls || startLoading || stopLoading" @click="stopPython">{{ t('deploy.stopBackend') }}</el-button>
            <el-button
              type="success"
              plain
              :disabled="!health.healthy"
              @click="openDocs"
            >
              {{ t('deploy.apiDocs') }}
            </el-button>
          </div>
          <el-alert v-if="actionError || healthError" class="panel-alert" :title="actionError || t('deploy.refreshCheck')" type="error" show-icon :closable="false" />
          <details class="signal-row">
            <summary>{{ t('deploy.diagnostics') }}</summary>
            <p><code>/api/ping</code> {{ redactDiagnosticText(healthError) }}</p>
            <p><code>/api/health</code> {{ redactDiagnosticText(systemStore.controlHealthError || '') }}</p>
            <p><code>/health</code> {{ dependencyHealth.status }} {{ redactDiagnosticText(dependencyHealth.error) }}</p>
            <small v-if="dependencyHealth.durationMs !== null">{{ dependencyHealth.durationMs }}ms / {{ dependencyHealth.budgetMs ?? '—' }}ms · loop lag={{ dependencyHealth.loopLagMs ?? '—' }}ms</small>
            <ul v-if="dependencyHealth.components.length">
              <li v-for="component in dependencyHealth.components" :key="component.name">{{ component.name }} · {{ component.status }} · {{ redactDiagnosticText(component.message || '') }} · {{ component.response_time_ms ?? '—' }}ms / {{ component.budget_ms ?? '—' }}ms</li>
            </ul>
            <p><code>/api/readiness</code> {{ redactDiagnosticText(readiness.error || readiness.message) }}</p>
            <p v-if="actionDetail">{{ redactDiagnosticText(actionDetail) }}</p>
          </details>
        </el-card>

        <el-card class="panel-card command-card" shadow="never">
          <template #header>
            <div class="card-head">
              <div>
                <strong>{{ t('deploy.startCommand') }}</strong>
              </div>
              <el-tag type="primary">{{ platformCommands.label }}</el-tag>
            </div>
          </template>
          <div class="command-list">
            <article v-for="command in commandCards" :key="command.title" class="command-item">
              <div>
                <strong>{{ command.title }}</strong>
                <code>{{ command.command }}</code>
              </div>
              <el-button size="small" plain @click="copyCommand(command.command)">{{ t('deploy.copy') }}</el-button>
            </article>
          </div>
        </el-card>
      </section>
  </div>
</template>

<script setup lang="ts">
import { ElAlert } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import { ElCard } from 'element-plus'
import 'element-plus/es/components/card/style/css'
import { ElTag } from 'element-plus'
import 'element-plus/es/components/tag/style/css'
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { t } from '@/i18n'
import { systemClient, summaryClient } from '@/api/client'
import { CONTROL_ORIGIN, requestJson, resolveBackendUrl } from '@/api/clients/http-client'
import { getOnboardingApi } from '@/domains/onboarding/onboardingApi'
import { buildDeployPlatformCommands, resolveDeployPlatform } from '../platform-commands'
import { redactDiagnosticText } from '@/app/runtime/companionDiagnosticExport'
import { describeFailure } from '@/shared/errors/describe-error'
import { usePanelLifecycle } from '@/app/composables/usePanelLifecycle'
import { useSystemStore } from '@/stores/systemStore'

const emit = defineEmits<{ 'history-changed': [] }>()
const systemStore = useSystemStore()
const health = computed(() => ({
  healthy: systemStore.pythonRunning,
  message: !systemStore.statusChecked ? t('deploy.waitingHealth')
    : systemStore.pythonRunning ? t('deploy.backendHealthy') : t('deploy.backendOffline'),
}))
const healthError = computed(() => systemStore.pythonHealthError || '')
const control = computed(() => ({
  healthy: systemStore.controlRunning,
}))

const readiness = reactive({
  checked: false,
  ready: false,
  message: '',
  error: '',
})

interface HealthComponent {
  name: string; status: string; message: string; response_time_ms?: number; budget_ms?: number
}
const dependencyHealth = reactive({
  status: 'unknown', error: '', durationMs: null as number | null,
  budgetMs: null as number | null, loopLagMs: null as number | null, components: [] as HealthComponent[],
})
const signalsLoading = ref(false)
const healthLoading = ref(false)
const readinessLoading = ref(false)
const startLoading = ref(false)
const cancelLoading = ref(false)
const stopLoading = ref(false)
const actionError = ref('')
const actionDetail = ref('')
const dependencyHealthLabel = (status: string) => {
  if (status === 'healthy') return t('deploy.normal')
  if (status === 'degraded') return t('deploy.degraded')
  if (status === 'unhealthy') return t('deploy.unhealthy')
  if (status === 'unavailable') return t('deploy.checkFailed')
  if (status === 'pending') return t('deploy.waitingHealth')
  return t('deploy.unknownStatus')
}
const dependencyName = (name: string) => {
  const known = ['llm', 'tts', 'asr', 'ocr', 'database', 'memory']
  return t(known.includes(name) ? `deploy.component.${name}` : 'deploy.component.unknown')
}
let refreshGeneration = 0
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const checkReadiness = async () => {
  if (!pageLifecycle.active.value || !health.value.healthy || readinessLoading.value) return
  const gen = refreshGeneration
  Object.assign(readiness, { checked: false, ready: false, message: '', error: '' })
  readinessLoading.value = true
  try {
    const data = await summaryClient.getReadiness()
    if (gen !== refreshGeneration) return
    readiness.checked = true
    readiness.ready = data.ready
    const checks = isRecord(data.checks) ? data.checks : {}
    const llm = isRecord(checks.llm) ? checks.llm : null
    readiness.message = !data.ready && typeof llm?.message === 'string' ? llm.message : ''
  } catch (error) {
    if (gen !== refreshGeneration) return
    readiness.error = describeFailure(error, t('deploy.readinessFailed'))
  } finally {
    if (gen === refreshGeneration) {
      readinessLoading.value = false
    }
  }
}

const checkDependencies = async () => {
  const gen = refreshGeneration
  signalsLoading.value = true
  try {
    const data = await requestJson<{
      status: string; duration_ms?: number; budget_ms?: number; loop_lag_ms?: number; components?: HealthComponent[]
    }>(`${CONTROL_ORIGIN}/health`, { timeoutMs: 6500 })
    if (gen !== refreshGeneration) return
    Object.assign(dependencyHealth, {
      status: data.status, error: '',
      durationMs: data.duration_ms ?? null, budgetMs: data.budget_ms ?? null, loopLagMs: data.loop_lag_ms ?? null,
      components: Array.isArray(data.components) ? data.components : [],
    })
  } catch (error) {
    if (gen !== refreshGeneration) return
    Object.assign(dependencyHealth, { status: 'unavailable', error: describeFailure(error, t('deploy.healthCheckFailed')),
      components: [], durationMs: null, budgetMs: null, loopLagMs: null })
  } finally {
    if (gen === refreshGeneration) signalsLoading.value = false
  }
}

const startPython = async () => {
  if (startLoading.value || stopLoading.value) return
  startLoading.value = true
  actionError.value = ''
  actionDetail.value = ''
  try {
    const pending = getOnboardingApi().startBackend({ checkTextReadiness: false })
    emit('history-changed')
    const snapshot = await pending
    const backend = snapshot.probes.find(probe => probe.id === 'backend.service')
    if (backend?.status === 'ready') {
      ElMessage.success(t('deploy.started'))
    } else if (backend?.status !== 'cancelled' && !(cancelLoading.value && backend?.status === 'running')) {
      actionDetail.value = backend?.message || ''
      actionError.value = t('deploy.startRetry')
      ElMessage.error(actionError.value)
    }
  } catch (error) {
    actionDetail.value = error instanceof Error ? error.message : ''
    actionError.value = t('deploy.startRetry')
    ElMessage.error(actionError.value)
  } finally {
    startLoading.value = false
    emit('history-changed')
    await refreshAll(true)
  }
}

const cancelStart = async () => {
  if (!startLoading.value || cancelLoading.value) return
  cancelLoading.value = true
  try {
    const api = getOnboardingApi()
    const snapshot = await api.snapshot()
    if (!startLoading.value) return
    if (snapshot.operation === 'backend_start') await api.cancelBackend()
    emit('history-changed')
  } catch (error) {
    actionDetail.value = error instanceof Error ? error.message : ''
    actionError.value = t('deploy.cancelRetry')
    ElMessage.error(actionError.value)
  } finally {
    cancelLoading.value = false
  }
}

const stopPython = async () => {
  if (stopLoading.value || startLoading.value) return
  if (!hasElectronPythonControls.value) {
    ElMessage.info(t('deploy.browserStop'))
    return
  }
  try {
    await ElMessageBox.confirm(
      t('deploy.stopConfirm'),
      t('deploy.stopConfirmTitle'),
      {
        confirmButtonText: t('deploy.stopBackend'),
        cancelButtonText: t('deploy.cancel'),
        type: 'warning',
      },
    )
  } catch {
    return
  }

  stopLoading.value = true
  actionError.value = ''
  actionDetail.value = ''
  try {
    const res = await systemClient.stopPython()
    if (!res) {
      ElMessage.info(t('deploy.browserStop'))
      return
    }

    if (res.success) {
      ElMessage.success(t('deploy.stopped'))
    } else {
      actionDetail.value = res.error || ''
      actionError.value = t('deploy.stopRetry')
      ElMessage.error(actionError.value)
    }
  } catch (error) {
    actionDetail.value = error instanceof Error ? error.message : ''
    actionError.value = t('deploy.stopRetry')
    ElMessage.error(actionError.value)
  } finally {
    stopLoading.value = false
    await refreshAll(true)
  }
}

const openDocs = async () => {
  let docsUrl = `${CONTROL_ORIGIN}/docs`
  try {
    docsUrl = await resolveBackendUrl('/docs')
    await systemClient.openExternal(docsUrl)
  } catch {
    ElMessage.info(t('deploy.openDocsBrowser', { url: docsUrl }))
  }
}

const copyCommand = async (command: string) => {
  try {
    await navigator.clipboard.writeText(command)
    ElMessage.success(t('deploy.copied'))
  } catch {
    ElMessage.warning(t('deploy.copyFailed'))
  }
}

const hasElectronPythonControls = computed(() => Boolean(window.petApi?.python?.stop))
const canStartPython = computed(() => Boolean(window.petApi?.onboarding?.startBackend) || control.value.healthy)
const refreshing = computed(() => healthLoading.value || readinessLoading.value || signalsLoading.value)
const healthIsError = computed(() => systemStore.statusChecked && !health.value.healthy)
const healthTone = computed<'success' | 'warning' | 'danger' | 'info'>(() => {
  if (health.value.healthy) return 'success'
  if (healthIsError.value) return 'danger'
  return 'warning'
})
const platformCommands = buildDeployPlatformCommands(resolveDeployPlatform(navigator.userAgent))
const commandCards = platformCommands.commands

const resetDetailChecks = () => {
  Object.assign(readiness, { checked: false, ready: false, message: '', error: '' })
  Object.assign(dependencyHealth, {
    status: 'unknown', error: '', durationMs: null, budgetMs: null, loopLagMs: null, components: [],
  })
  readinessLoading.value = false
  signalsLoading.value = false
}

const refreshAll = async (force = false) => {
  if (!pageLifecycle.active.value) {
    if (force) await systemStore.refreshServiceStatus(true)
    return
  }
  const generation = ++refreshGeneration
  resetDetailChecks()
  healthLoading.value = true
  await systemStore.refreshServiceStatus(force)
  if (generation !== refreshGeneration) return
  healthLoading.value = false
  if (systemStore.pythonRunning) await checkDependencies()
}

watch(() => systemStore.pythonRunning, (running) => {
  if (!running && !healthLoading.value) {
    refreshGeneration++
    resetDetailChecks()
  }
})
const pageLifecycle = usePanelLifecycle(refreshAll, () => {
  refreshGeneration++
  healthLoading.value = false
  resetDetailChecks()
})
</script>

<style scoped>
.signal-row { margin-block: 12px; overflow-wrap: anywhere; }
.signal-row strong { margin-right: 10px; }
.signal-row p { margin-block: 6px; }
.signal-row small { color: var(--yui-text-muted); }
.deploy-console {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.deploy-grid { display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr) minmax(0, .7fr); }

.panel-card,
.command-item {
  border: 1px solid var(--yui-border);
  background: var(--yui-surface);
  box-shadow: var(--yui-shadow-card);
}

.panel-card {
  border-radius: var(--yui-radius-card);
}

.card-head,
.actions,
.command-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.card-head > div:first-child,
.command-item > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.command-item strong {
  color: var(--yui-text);
}

.actions {
  justify-content: flex-start;
  flex-wrap: wrap;
  margin-top: 14px;
}

.panel-alert {
  margin-top: 12px;
  border-radius: 14px;
}

.command-item {
  padding: 12px;
  border-radius: var(--yui-radius-card);
}

.command-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.command-item code {
  display: block;
  margin-top: 6px;
  overflow-wrap: anywhere;
  color: var(--yui-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}

@media (max-width: 960px) { .deploy-grid { grid-template-columns: 1fr; } }

@media (max-width: 760px) {
  .card-head,
  .command-item {
    align-items: flex-start;
  }

  .card-head,
  .command-item {
    flex-direction: column;
  }

}
</style>
