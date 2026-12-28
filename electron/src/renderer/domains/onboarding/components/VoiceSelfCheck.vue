<template>
  <section class="voice-check">
    <h3>{{ t('onboarding.voiceCheck.title') }}</h3>
    <div class="voice-check-actions">
      <el-button :disabled="Boolean(action)" :loading="action === 'services'" @click="checkServices">
        {{ t('onboarding.optional.voiceChain') }}
      </el-button>
      <el-button :disabled="Boolean(action)" :loading="action === 'microphone'" @click="checkDevice('microphone')">
        {{ t('onboarding.optional.microphone') }}
      </el-button>
      <el-button :disabled="Boolean(action)" :loading="action === 'speaker'" @click="checkDevice('speaker')">
        {{ t('onboarding.optional.speaker') }}
      </el-button>
    </div>
    <template v-for="check in checks" :key="check">
      <p v-if="results[check]" role="status">{{ results[check] }}</p>
      <p v-if="errors[check]" role="alert">{{ errors[check] }}</p>
      <details v-if="errorDetails[check]">
        <summary>{{ t('onboarding.probeDetails') }}</summary>
        <p>{{ errorDetails[check] }}</p>
      </details>
    </template>
  </section>
</template>

<script setup lang="ts">
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import { reactive, ref } from 'vue'
import type { OnboardingDeviceProbeReport, OnboardingProbeId } from '@/../shared/onboarding-readiness'
import { t } from '@/i18n'
import { getOnboardingApi } from '../onboardingApi'

const voiceProbes = ['asr.runtime', 'tts.status'] as const satisfies readonly OnboardingProbeId[]
const checks = ['services', 'microphone', 'speaker'] as const
type Check = typeof checks[number]
const action = ref<Check | null>(null)
const results = reactive({ services: '', microphone: '', speaker: '' })
const errors = reactive({ services: '', microphone: '', speaker: '' })
const errorDetails = reactive({ services: '', microphone: '', speaker: '' })

const actionableError = (message: string) => Object.assign(new Error(message), { name: 'OnboardingActionError' })

const run = async (kind: Check, operation: () => Promise<string>) => {
  if (action.value) return
  action.value = kind
  results[kind] = ''
  errors[kind] = ''
  errorDetails[kind] = ''
  try {
    results[kind] = await operation()
  } catch (cause) {
    errors[kind] = cause instanceof Error && cause.name === 'OnboardingActionError'
      ? cause.message : t('onboarding.actionFailed')
    if (!(cause instanceof Error) || cause.name !== 'OnboardingActionError') {
      errorDetails[kind] = cause instanceof Error ? cause.message : ''
    }
  } finally {
    action.value = null
  }
}

const checkServices = () => run('services', async () => {
  const api = getOnboardingApi()
  const current = await api.snapshot()
  if (current.operation !== 'idle') throw actionableError(t('onboarding.checking'))
  const next = await api.runProbe({ probeIds: [...voiceProbes] })
  if (next.state === 'cancelled') return t('onboarding.voiceCheck.cancelled')
  const blocked = voiceProbes.filter(id => !next.probes.some(probe => probe.id === id && probe.status === 'ready'))
  if (blocked.length) throw actionableError(t('onboarding.voiceCheck.unavailable', {
    services: blocked.map(id => t(`onboarding.probe.${id}`)).join(t('onboarding.voiceCheck.separator')),
  }))
  return t('onboarding.voiceCheck.ready')
})

const playTestTone = async () => {
  const audio = new AudioContext()
  try {
    await audio.resume()
    const tone = audio.createOscillator()
    const volume = audio.createGain()
    volume.gain.value = 0.035
    tone.connect(volume).connect(audio.destination)
    await new Promise<void>(resolve => {
      tone.onended = () => resolve()
      tone.start()
      tone.stop(audio.currentTime + 0.18)
    })
  } finally {
    if (audio.state !== 'closed') await audio.close()
  }
}

const microphoneFailure = (cause: unknown): OnboardingDeviceProbeReport['messageCode'] => {
  if (cause instanceof DOMException) {
    if (['NotAllowedError', 'SecurityError'].includes(cause.name)) return 'permission_denied'
    if (['NotFoundError', 'OverconstrainedError'].includes(cause.name)) return 'no_device'
  }
  return 'test_failed'
}

const checkDevice = (kind: 'microphone' | 'speaker') => run(kind, async () => {
  const probeId = kind === 'microphone' ? 'host.microphone' : 'host.speaker'
  let report: OnboardingDeviceProbeReport
  let failure = ''
  try {
    if (kind === 'microphone') {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new DOMException(t('onboarding.optional.microphoneUnsupported'), 'NotFoundError')
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach(track => track.stop())
    } else {
      await playTestTone()
    }
    report = { probeId, outcome: 'ready', messageCode: kind === 'microphone' ? 'permission_granted' : 'test_completed' }
  } catch (cause) {
    report = { probeId, outcome: 'unavailable', messageCode: kind === 'microphone' ? microphoneFailure(cause) : 'test_failed' }
    failure = t(`onboarding.optional.${kind}Failed`)
    errorDetails[kind] = [errorDetails[kind], cause instanceof Error ? cause.message : ''].filter(Boolean).join('\n')
  }
  const label = t(kind === 'microphone' ? 'onboarding.optional.microphonePassed' : 'onboarding.optional.speakerPlayed')
  try {
    await getOnboardingApi().reportDeviceProbe(report)
  } catch (cause) {
    if (!failure) results[kind] = label
    if (!failure) failure = t('onboarding.actionFailed')
    errorDetails[kind] = [errorDetails[kind], cause instanceof Error ? cause.message : ''].filter(Boolean).join('\n')
    throw actionableError(failure)
  }
  if (failure) throw actionableError(failure)
  return label
})
</script>

<style scoped>
.voice-check { display: grid; gap: 10px; margin-top: 16px; }
.voice-check h3, .voice-check p { margin: 0; overflow-wrap: anywhere; }
.voice-check h3 { font-size: 15px; }
.voice-check-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.voice-check-actions :deep(.el-button + .el-button) { margin-left: 0; }
.voice-check [role="alert"] { color: var(--yui-danger, #b91c1c); }
</style>
