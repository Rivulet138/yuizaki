<template>
  <section class="runtime-readiness">
    <div class="runtime-header">
      <h2>{{ t('onboarding.diagnostics.title') }}</h2>
      <el-button type="primary" :loading="action === 'scan'" :disabled="loading || busy" @click="fullScan">
        {{ t('onboarding.scanAll') }}
      </el-button>
      <el-button v-if="cancellable && !starting" @click="cancel">
        {{ t('onboarding.cancelChecks') }}
      </el-button>
      <el-button v-else-if="retryIds.length" :loading="action === 'repair'" :disabled="busy" @click="retry">
        {{ t('onboarding.retryFailed') }}
      </el-button>
    </div>
    <AsyncState :loading="loading && !snapshot" :error="!snapshot ? loadError : ''" @retry="refresh()">
      <p v-if="busy" role="status">{{ t('onboarding.checking') }}</p>
      <p v-else-if="snapshot?.state === 'cancelled'" role="status">{{ t('onboarding.diagnostics.cancelled') }}</p>
      <p v-else-if="!snapshot?.probes.length">{{ t('onboarding.diagnostics.empty') }}</p>
      <p v-if="snapshot?.probes.length">{{ t('onboarding.diagnostics.history') }}</p>
      <OnboardingReadinessRail v-if="issues.length" :probes="issues" :busy="busy" @repair="repair" />
      <details v-if="healthy.length">
        <summary>{{ t('onboarding.diagnostics.passed', { count: healthy.length }) }}</summary>
        <OnboardingReadinessRail :probes="healthy" :busy="busy" />
      </details>
    </AsyncState>
    <p v-if="actionError || (snapshot && loadError)" role="alert">{{ actionError || loadError }}</p>
    <details ref="deviceChecks">
      <summary>{{ t('onboarding.voiceCheck.title') }}</summary>
      <VoiceSelfCheck @device-reported="refresh(false)" />
    </details>
  </section>
</template>

<script setup lang="ts">
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ONBOARDING_DEVICE_PROBE_IDS, type OnboardingProbeId, type OnboardingRepairActionId } from '@/../shared/onboarding-readiness'
import { t } from '@/i18n'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import OnboardingReadinessRail from './OnboardingReadinessRail.vue'
import VoiceSelfCheck from './VoiceSelfCheck.vue'
import { useReadinessCheck } from '../useReadinessCheck'

const route = useRoute()
const router = useRouter()
const deviceChecks = ref<HTMLDetailsElement | null>(null)
const { api, snapshot, loading, loadError, actionError, action, busy, starting, cancellable, start, stop, refresh, run, cancel } = useReadinessCheck()
const issues = computed(() => (snapshot.value?.probes ?? []).filter(probe => probe.status !== 'ready').map(probe =>
  probe.repairActionId === 'backend.retry' ? { ...probe, repairActionId: null } : probe,
))
const healthy = computed(() => snapshot.value?.probes.filter(probe => probe.status === 'ready') ?? [])
const retryIds = computed(() => issues.value.filter(probe =>
  !ONBOARDING_DEVICE_PROBE_IDS.some(id => id === probe.id)
  && ['failed', 'degraded', 'unavailable', 'cancelled', 'needs_user'].includes(probe.status)
).map(probe => probe.id))
const fullScan = () => run('scan', () => api.runProbe())
const retry = () => {
  const runId = snapshot.value?.runId
  if (!runId || !retryIds.value.length) return
  return run('repair', () => api.retry({ runId, probeIds: retryIds.value }))
}
const repair = (actionId: OnboardingRepairActionId, probeId: OnboardingProbeId) => {
  if (actionId.startsWith('navigate:')) {
    if (ONBOARDING_DEVICE_PROBE_IDS.some(id => id === probeId) && deviceChecks.value) {
      deviceChecks.value.open = true
      deviceChecks.value.scrollIntoView({ block: 'nearest' })
      return
    }
    const name = actionId.slice('navigate:'.length)
    const section = probeId.startsWith('llm.') ? 'llm'
      : probeId === 'asr.runtime' ? 'asr'
        : probeId === 'tts.status' ? 'voice'
          : probeId === 'memory.status' ? 'memory' : undefined
    return router.push({ name, params: { workspaceId: route.params.workspaceId || 'default' }, query: name === 'settings' ? { section } : {} })
  }
  return run('repair', () => api.runRepair({ actionId }))
}
defineExpose({ refresh })
onMounted(() => start())
onActivated(() => start())
onDeactivated(stop)
onBeforeUnmount(stop)
</script>

<style scoped>
.runtime-readiness { display: grid; gap: 12px; padding: 16px; background: var(--yui-surface); border: 1px solid var(--yui-border); border-radius: var(--yui-radius-card); }
.runtime-header { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.runtime-header h2 { flex: 1 1 auto; margin: 0; font-size: 16px; }
.runtime-header :deep(.el-button + .el-button) { margin-left: 0; }
.runtime-readiness p { margin: 0; overflow-wrap: anywhere; }
.runtime-readiness [role="alert"] { color: var(--yui-danger, #b91c1c); }
.runtime-readiness summary { cursor: pointer; padding-block: 6px; }
</style>
