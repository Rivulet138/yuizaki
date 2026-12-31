<template>
  <slot v-if="completed" />
  <div v-else class="onboarding-page">
    <header class="onboarding-header drag">
      <h1>{{ t('onboarding.title') }}</h1>
      <div class="onboarding-header-actions no-drag">
        <el-select
          :model-value="currentLocale"
          class="language-select"
          :aria-label="t('language.select')"
          @change="changeLanguage"
        >
          <el-option v-for="locale in supportedLocales" :key="locale" :label="localeLabel(locale)" :value="locale" />
        </el-select>
        <div v-if="windowApi" class="window-actions" :aria-label="t('topbar.windowControls')">
          <button type="button" :title="t('topbar.minimize')" :aria-label="t('topbar.minimize')" @click="windowApi.minimize()">
            <el-icon><Minus /></el-icon>
          </button>
          <button type="button" :title="t('topbar.maximize')" :aria-label="t('topbar.maximize')" @click="windowApi.maximize()">
            <el-icon><FullScreen /></el-icon>
          </button>
          <button type="button" :title="t('topbar.close')" :aria-label="t('topbar.close')" @click="windowApi.close()">
            <el-icon><Close /></el-icon>
          </button>
        </div>
      </div>
    </header>

    <main class="onboarding-body">
      <AsyncState :loading="loading && !snapshot" :error="!snapshot && loadError ? t('onboarding.loadFailed') : ''" @retry="refresh()">
        <h2>{{ t(ready ? 'onboarding.textReady' : 'onboarding.textBlocked') }}</h2>
        <p v-if="!ready" role="status">{{ t(summaryKey) }}</p>
        <p v-if="textCheckNeedsAttention" class="onboarding-reason">{{ t('onboarding.model.checkAgain') }}</p>

        <OnboardingModelSetup
          v-if="textCheckNeedsAttention"
          :checking="busy"
          @saving="saving = $event"
          @saved="checkText"
        />
      </AsyncState>
      <p v-if="actionError || (snapshot && loadError)" class="onboarding-error" role="alert">
        {{ t(actionError ? 'onboarding.actionFailed' : 'onboarding.loadFailed') }}
      </p>
      <footer class="onboarding-actions">
        <el-button v-if="!ready" text @click="enterApp">{{ t('onboarding.skipAndContinue') }}</el-button>
        <el-button v-if="ready" type="primary" @click="enterApp">{{ t('onboarding.startChatting') }}</el-button>
        <el-button v-else-if="cancellable" plain @click="cancel">
          {{ t(starting ? 'onboarding.backend.cancelStart' : 'onboarding.cancelChecks') }}
        </el-button>
        <el-button v-else-if="backendNeedsStart && !busy" type="primary" @click="startBackend">
          {{ t('onboarding.backend.start') }}
        </el-button>
        <el-button v-else-if="backendAvailable && !busy && !saving" plain @click="checkText">
          {{ t('onboarding.checkText') }}
        </el-button>
      </footer>
    </main>
  </div>
</template>

<script setup lang="ts">
import { ElButton, ElIcon, ElOption, ElSelect } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/icon/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/option/style/css'
import { Close, FullScreen, Minus } from '@element-plus/icons-vue'
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { ONBOARDING_REQUIRED_TEXT_PROBES } from '@/../shared/onboarding-readiness'
import { currentLocale, localeLabel, setLocale, supportedLocales, t } from '@/i18n'
import AsyncState from '@/shared/components/feedback/AsyncState.vue'
import { useReadinessCheck } from '../useReadinessCheck'

const OnboardingModelSetup = defineAsyncComponent(() => import('../components/OnboardingModelSetup.vue'))
const completionKey = 'yuizaki.onboarding.completed.v1'
const completed = ref(window.localStorage.getItem(completionKey) === 'true')
const saving = ref(false)
const windowApi = window.petApi?.window
const { api, snapshot, loading, loadError, actionError, busy, starting, cancellable, start, stop, refresh, run, cancel } = useReadinessCheck()
const ready = computed(() => snapshot.value?.readyForText && !busy.value && !saving.value)
const backend = computed(() => snapshot.value?.probes.find(probe => probe.id === 'backend.service'))
const backendAvailable = computed(() => backend.value?.status === 'ready')
const backendNeedsStart = computed(() => snapshot.value?.operation === 'idle' && !backendAvailable.value)
const textCheckNeedsAttention = computed(() => Boolean(!ready.value && backendAvailable.value && !busy.value && !saving.value
  && snapshot.value?.probes.some(probe => probe.requiredForText
    && ['failed', 'unavailable', 'needs_user'].includes(probe.status))))
const summaryKey = computed(() => busy.value || saving.value ? 'onboarding.checking'
  : backendAvailable.value ? (textCheckNeedsAttention.value ? 'onboarding.model.description' : 'onboarding.backend.available')
    : 'onboarding.backend.unavailable')
const startBackend = () => run('start', () => api.startBackend({ checkTextReadiness: false }))
const checkText = () => run('scan', () => api.runProbe({ probeIds: [...ONBOARDING_REQUIRED_TEXT_PROBES] }))

const changeLanguage = async (value: string) => {
  actionError.value = ''
  try {
    await setLocale(value, { persistSettings: backendAvailable.value })
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : t('onboarding.actionFailed')
  }
}

const enterApp = () => {
  window.localStorage.setItem(completionKey, 'true')
  completed.value = true
  stop()
}

onMounted(() => { if (!completed.value) start(true) })
onBeforeUnmount(stop)
</script>

<style scoped>
.onboarding-page { box-sizing: border-box; height: 100%; overflow: auto; padding: 16px 24px; background: var(--yui-app-bg); color: var(--yui-text); }
.onboarding-header, .onboarding-header-actions, .window-actions, .onboarding-actions { display: flex; align-items: center; gap: 8px; }
.onboarding-header { justify-content: space-between; flex-wrap: wrap; }
.onboarding-header h1 { margin: 0; font-size: 18px; }
.language-select { width: 132px; }
.window-actions button { display: grid; place-items: center; width: 36px; height: 36px; border: 1px solid var(--yui-border); border-radius: 8px; background: var(--yui-surface); color: inherit; cursor: pointer; }
.window-actions button:hover, .window-actions button:focus-visible { background: var(--yui-accent-soft); }
.onboarding-body { width: min(100%, 580px); margin: clamp(20px, 8vh, 72px) auto 0; }
.onboarding-body h2 { margin: 0 0 12px; font-size: clamp(20px, 4vw, 28px); }
.onboarding-body p { margin: 0 0 12px; overflow-wrap: anywhere; line-height: 1.5; }
.onboarding-reason { color: var(--yui-text-muted); }
.onboarding-error { color: var(--yui-danger, #b91c1c); }
.onboarding-actions { flex-wrap: wrap; justify-content: flex-end; margin-top: 16px; }
.onboarding-actions :deep(.el-button + .el-button) { margin-left: 0; }
@media (max-width: 480px) { .onboarding-page { padding: 12px; } }
</style>
