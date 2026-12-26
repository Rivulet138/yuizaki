import { describe, expect, it } from 'vitest'
import { buildTtsRuntimeMetricItems, formatTtsDuration, formatTtsLatencySummary } from './ttsRuntimePresentation'

const translate = (key: string) => ({
  'settings.tts.metric.empty': '—',
  'settings.tts.transport.pcm': 'PCM',
  'settings.tts.transport.wav': 'WAV',
  'settings.tts.provider.genie': 'Genie',
  'settings.tts.input.incremental': '增量',
  'settings.tts.input.segment': '分段',
  'settings.tts.metric.provider': 'Provider',
  'settings.tts.metric.input': 'Input',
  'settings.tts.metric.transport': 'Transport',
  'settings.tts.metric.alignment': 'Alignment',
  'settings.tts.metric.cancellation': 'Cancel',
  'settings.tts.metric.load': 'Load',
  'settings.tts.metric.loadQueue': 'Load queue',
  'settings.tts.metric.loadModel': 'Load model',
  'settings.tts.metric.warmup': 'Warmup',
  'settings.tts.metric.warmupQueue': 'Warmup queue',
  'settings.tts.metric.warmupInference': 'Warmup inference',
  'settings.tts.metric.wait': 'Wait',
  'settings.tts.metric.generation': 'Generation',
  'settings.tts.metric.cancel': 'Cancel',
}[key] || key)

describe('tts runtime presentation', () => {
  it('formats durations and latency summaries', () => {
    expect(formatTtsDuration(1250, translate)).toBe('1.25s')
    expect(formatTtsDuration(undefined, translate)).toBe('—')
    expect(formatTtsLatencySummary({ samples: 2, p50_ms: 10, p95_ms: 20 }, translate)).toBe('P50 10ms · P95 20ms · n=2')
  })

  it('projects runtime capabilities and metrics', () => {
    const items = buildTtsRuntimeMetricItems({
      provider: 'genie-tts',
      streaming_transport: 'wav',
      capabilities: {
        provider: 'genie-tts',
        locality: 'local',
        output_transport: 'pcm_s16le',
        input_text_streaming: true,
        alignment: 'viseme',
        cancellation: 'supported',
      },
      last_load_ms: 120,
    } as never, translate)
    expect(items[0]).toEqual({ label: 'Provider', value: 'Genie · settings.tts.locality.local', detail: '' })
    expect(items[1].value).toBe('增量')
    expect(items[2].value).toBe('PCM')
    expect(items[5].value).toBe('120ms')
  })
})
