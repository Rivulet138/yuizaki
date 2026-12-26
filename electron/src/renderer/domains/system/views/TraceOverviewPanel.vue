<template>
  <div class="trace-overview-panel">
    <section class="trace-hero panel-card">
      <div class="hero-metrics">
        <div v-for="metric in metrics" :key="metric.label" class="metric-card" :class="`tone-${metric.tone}`" :title="metric.desc">
          <span>{{ metric.label }}</span>
          <strong>{{ metric.value }}</strong>
        </div>
      </div>
    </section>

    <section class="experience-panel panel-card">
      <div class="section-header compact"><div><h3>{{ t('trace.experience.title') }}</h3></div></div>
      <div class="experience-grid">
        <div v-for="metric in primaryLatencyMetrics" :key="metric.key" class="experience-metric" :title="latencyTitle(metric)">
          <span>{{ metric.label }}</span>
          <strong>{{ formatLatency(metric.p50) }}</strong>
        </div>
      </div>
      <details v-if="secondaryLatencyMetrics.length" class="experience-more">
        <summary>{{ t('trace.experience.more') }}</summary>
        <div class="experience-grid experience-grid--secondary">
          <div v-for="metric in secondaryLatencyMetrics" :key="metric.key" class="experience-metric" :title="latencyTitle(metric)">
            <span>{{ metric.label }}</span>
            <strong>{{ formatLatency(metric.p50) }}</strong>
          </div>
        </div>
      </details>
      <div class="experience-rates">
        <span :title="`${experienceMetrics?.interrupts.by_source.voice?.hits ?? 0}/${experienceMetrics?.interrupts.by_source.voice?.requests ?? 0}`">{{ t('trace.experience.voiceInterrupt') }} <strong>{{ formatRate(experienceMetrics?.interrupts.by_source.voice?.hit_rate) }}</strong></span>
        <span :title="`${experienceMetrics?.interrupts.by_source.manual?.hits ?? 0}/${experienceMetrics?.interrupts.by_source.manual?.requests ?? 0}`">{{ t('trace.experience.manualInterrupt') }} <strong>{{ formatRate(experienceMetrics?.interrupts.by_source.manual?.hit_rate) }}</strong></span>
        <span :title="`${experienceMetrics?.tools.successes ?? 0}/${experienceMetrics?.tools.calls ?? 0}`">{{ t('trace.experience.toolSuccess') }} <strong>{{ formatRate(experienceMetrics?.tools.success_rate) }}</strong></span>
        <span :title="t('trace.experience.playbackRecoveryTitle', { successes: experienceMetrics?.voice_runtime?.playback_recovery.successes ?? 0, attempts: experienceMetrics?.voice_runtime?.playback_recovery.attempts ?? 0, underruns: experienceMetrics?.voice_runtime?.playback_recovery.underruns ?? 0 })">{{ t('trace.experience.playbackRecovery') }} <strong>{{ formatRate(experienceMetrics?.voice_runtime?.playback_recovery.success_rate) }}</strong></span>
        <span :title="t('trace.experience.visualCallsTitle', { analyzed: experienceMetrics?.visual?.analysis_requests ?? 0, frames: experienceMetrics?.visual?.frames ?? 0, reused: experienceMetrics?.visual?.analysis_skipped ?? 0 })">{{ t('trace.experience.visualCalls') }} <strong>{{ formatRate(experienceMetrics?.visual?.analysis_rate) }}</strong></span>
        <span :title="`${experienceMetrics?.visual?.usable ?? 0}/${experienceMetrics?.visual?.completed ?? 0}`">{{ t('trace.experience.visualVerdict') }} <strong>{{ formatRate(experienceMetrics?.visual?.usable_rate) }}</strong></span>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { toRefs } from 'vue'
import { t } from '@/i18n'
import type { ExperienceMetricsSnapshot } from '@/../shared/agent'

interface TraceMetric {
  label: string
  value: number
  desc: string
  tone: 'blue' | 'emerald' | 'amber' | 'rose'
}
interface LatencyMetric {
  key: string
  label: string
  p50: number | null
  p95: number | null
  samples: number
}

const props = defineProps<{
  metrics: TraceMetric[]
  primaryLatencyMetrics: LatencyMetric[]
  secondaryLatencyMetrics: LatencyMetric[]
  experienceMetrics: ExperienceMetricsSnapshot | null
}>()
const { metrics, primaryLatencyMetrics, secondaryLatencyMetrics, experienceMetrics } = toRefs(props)
const formatLatency = (value: number | null | undefined) => {
  if (value == null || !Number.isFinite(value)) return t('trace.latency.unsampled')
  if (value >= 1000) return t('trace.duration.seconds', { value: (value / 1000).toFixed(2) })
  return t('trace.duration.milliseconds', { value: Math.round(value) })
}
const formatRate = (value: number | null | undefined) => {
  if (value == null || !Number.isFinite(value)) return t('trace.latency.unsampled')
  return `${Math.round(value * 100)}%`
}
const latencyTitle = (metric: LatencyMetric) => t('trace.experience.latencyTitle', {
  label: metric.label,
  p95: formatLatency(metric.p95),
  samples: metric.samples,
})
</script>

<style scoped src="./AgentTracePanel.css"></style>
<style scoped>
.trace-overview-panel {
  display: contents;
}
</style>
