import type { TtsRuntimeStatusResponse } from '@/api/clients/settings-client'

export type TtsRuntimeMetricItem = {
  label: string
  value: string
  detail: string
}

type Translate = (key: string) => string

type TtsLatencySummary = {
  samples: number
  p50_ms?: number | null
  p95_ms?: number | null
}

export const formatTtsDuration = (value: number | null | undefined, translate: Translate): string => {
  const numericValue = Number(value)
  if (!Number.isFinite(numericValue)) return translate('settings.tts.metric.empty')
  if (numericValue >= 1000) {
    const seconds = numericValue / 1000
    return `${seconds.toFixed(seconds >= 10 ? 1 : 2)}s`
  }
  return `${Math.max(0, Math.round(numericValue))}ms`
}

export const formatTtsLatencySummary = (summary: TtsLatencySummary | undefined, translate: Translate): string => {
  if (!summary?.samples) return ''
  return `P50 ${formatTtsDuration(summary.p50_ms, translate)} · P95 ${formatTtsDuration(summary.p95_ms, translate)} · n=${summary.samples}`
}

export const buildTtsRuntimeMetricItems = (
  snapshot: TtsRuntimeStatusResponse | null | undefined,
  translate: Translate,
): TtsRuntimeMetricItem[] => {
  const capabilities = snapshot?.capabilities
  const transportMode = capabilities?.output_transport === 'unavailable'
    ? undefined
    : capabilities?.output_transport || snapshot?.streaming_transport
  const transport = transportMode === 'pcm_s16le'
    ? translate('settings.tts.transport.pcm')
    : transportMode === 'wav'
      ? translate('settings.tts.transport.wav')
      : translate('i18n.unknown')
  const locality = capabilities?.locality
    ? translate(`settings.tts.locality.${capabilities.locality}`)
    : translate('i18n.unknown')
  const providerId = snapshot?.provider || capabilities?.provider
  const provider = providerId === 'genie-tts'
    ? translate('settings.tts.provider.genie')
    : providerId || translate('i18n.unknown')
  const inputMode = capabilities
    ? capabilities.input_text_streaming
      ? translate('settings.tts.input.incremental')
      : translate('settings.tts.input.segment')
    : translate('i18n.unknown')
  const alignment = capabilities?.alignment
    ? translate(`settings.tts.alignment.${capabilities.alignment}`)
    : translate('i18n.unknown')
  const cancellation = capabilities?.cancellation
    ? translate(`settings.tts.cancellation.${capabilities.cancellation}`)
    : translate('i18n.unknown')
  const duration = (value?: number | null) => formatTtsDuration(value, translate)
  const latency = (summary?: TtsLatencySummary) => formatTtsLatencySummary(summary, translate)

  return [
    { label: translate('settings.tts.metric.provider'), value: `${provider} · ${locality}`, detail: '' },
    { label: translate('settings.tts.metric.input'), value: inputMode, detail: '' },
    { label: translate('settings.tts.metric.transport'), value: transport, detail: '' },
    { label: translate('settings.tts.metric.alignment'), value: alignment, detail: '' },
    { label: translate('settings.tts.metric.cancellation'), value: cancellation, detail: '' },
    { label: translate('settings.tts.metric.load'), value: duration(snapshot?.last_load_ms), detail: latency(snapshot?.load_latency_summary?.total) },
    { label: translate('settings.tts.metric.loadQueue'), value: duration(snapshot?.last_load_queue_ms), detail: latency(snapshot?.load_latency_summary?.queue) },
    { label: translate('settings.tts.metric.loadModel'), value: duration(snapshot?.last_load_model_ms), detail: latency(snapshot?.load_latency_summary?.model) },
    { label: translate('settings.tts.metric.warmup'), value: duration(snapshot?.last_warmup_ms), detail: latency(snapshot?.warmup_latency_summary?.total) },
    { label: translate('settings.tts.metric.warmupQueue'), value: duration(snapshot?.last_warmup_queue_ms), detail: latency(snapshot?.warmup_latency_summary?.queue) },
    { label: translate('settings.tts.metric.warmupInference'), value: duration(snapshot?.last_warmup_inference_ms), detail: latency(snapshot?.warmup_latency_summary?.inference) },
    { label: translate('settings.tts.metric.wait'), value: duration(snapshot?.last_ready_wait_ms), detail: latency(snapshot?.ready_wait_latency_summary) },
    { label: translate('settings.tts.metric.generation'), value: duration(snapshot?.last_generation_ms), detail: latency(snapshot?.generation_latency_summary) },
    { label: translate('settings.tts.metric.cancel'), value: duration(snapshot?.last_cancel_ms), detail: latency(snapshot?.cancel_latency_summary) },
  ]
}
