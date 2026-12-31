import type { TtsLatencySummary, TtsRuntimeStatusResponse } from '@/api/clients/settings-client'

export type TtsRuntimeMetric = { label: string; value: string; detail?: string }

const formatDuration = (ms: number | null | undefined) => {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`
}

const formatSamples = (summary: TtsLatencySummary | undefined) => {
  if (!summary?.samples) return ''
  const p50 = formatDuration(summary.p50_ms)
  const p95 = formatDuration(summary.p95_ms)
  return [p50 && `P50 ${p50}`, p95 && `P95 ${p95}`, `n=${summary.samples}`].filter(Boolean).join(' · ')
}

export const buildGenieRuntimeMetrics = (
  status: TtsRuntimeStatusResponse | null,
  t: (key: string) => string,
) => {
  const metrics: TtsRuntimeMetric[] = []
  if (status?.provider !== 'genie-tts') return metrics
  const add = (key: string, value: string, detail = '') => {
    metrics.push({ label: t(`settings.tts.metric.${key}`), value, ...(detail ? { detail } : {}) })
  }
  const caps = status.capabilities
  const unknown = t('i18n.unknown')
  add('provider', `${t('settings.tts.provider.genie')} · ${t('settings.tts.locality.local')}`)
  add('input', caps ? t(caps.input_text_streaming ? 'settings.tts.input.incremental' : 'settings.tts.input.segment') : unknown)

  const transport = caps?.output_transport ?? status.streaming_transport
  const sampleRate = status.streaming_sample_rate
  add('transport', transport === 'pcm_s16le' ? (sampleRate ? `PCM · ${sampleRate} Hz` : 'PCM') : transport === 'wav' ? 'WAV' : unknown)
  add('alignment', caps ? t(`settings.tts.alignment.${caps.alignment}`) : unknown)
  add('cancellation', caps ? t(`settings.tts.cancellation.${caps.cancellation}`) : unknown)

  const timings = [
    ['load', status.last_load_ms, status.load_latency_summary?.total],
    ['loadQueue', status.last_load_queue_ms, status.load_latency_summary?.queue],
    ['loadModel', status.last_load_model_ms, status.load_latency_summary?.model],
    ['warmup', status.last_warmup_ms, status.warmup_latency_summary?.total],
    ['warmupQueue', status.last_warmup_queue_ms, status.warmup_latency_summary?.queue],
    ['warmupInference', status.last_warmup_inference_ms, status.warmup_latency_summary?.inference],
    ['wait', status.last_ready_wait_ms, status.ready_wait_latency_summary],
    ['generation', status.last_generation_ms, status.generation_latency_summary],
    ['cancel', status.last_cancel_ms, status.cancel_latency_summary],
  ] as const
  for (const [name, ms, summary] of timings) {
    add(name, formatDuration(ms) || '—', formatSamples(summary))
  }
  return metrics
}

export function presentTtsFailure(error: string, genie: boolean) {
  const detail = error.trim()
  if (genie) {
    if (/Invalid ONNX model directory|The model directory .* does not exist or is not a directory/i.test(detail)) {
      // Genie appends a generic model inventory; keep the actual directory and missing-file report.
      return {
        key: 'settings.tts.status.modelFiles',
        detail: detail.split(/\r?\nA valid model folder/i, 1)[0].replace(/^=+\s*$/gm, '').trim(),
      }
    }
    if (/TTS reference audio not found|Both TTS ref_audio and ref_text are required/i.test(detail)) {
      return { key: 'settings.tts.status.referenceMissing', detail }
    }
  }
  return { key: genie ? 'settings.tts.status.genieFailed' : 'settings.tts.status.remoteFailed', detail }
}
