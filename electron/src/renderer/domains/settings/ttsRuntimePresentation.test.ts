import { expect, it } from 'vitest'
import { buildGenieRuntimeMetrics, presentTtsFailure } from './ttsRuntimePresentation'

it('shows measured Genie timings and transport without turning null measurements into 0 ms', () => {
  const snapshot = {
    provider: 'genie-tts', available: true, last_load_ms: 1530, last_generation_ms: 0,
    last_warmup_ms: null, streaming_transport: 'pcm_s16le' as const, streaming_sample_rate: 32000,
    load_latency_summary: { total: { samples: 2, p50_ms: 1530, p95_ms: 1900 } },
  }
  const metrics = buildGenieRuntimeMetrics(snapshot, key => key)
  expect(metrics).toHaveLength(14)
  expect(metrics).toEqual(expect.arrayContaining([
    { label: 'settings.tts.metric.transport', value: 'PCM · 32000 Hz' },
    { label: 'settings.tts.metric.load', value: '1.53 s', detail: 'P50 1.53 s · P95 1.90 s · n=2' },
    { label: 'settings.tts.metric.warmup', value: '—' },
    { label: 'settings.tts.metric.generation', value: '0 ms' },
  ]))
  expect(buildGenieRuntimeMetrics({ ...snapshot, provider: 'openai-compatible' }, key => key)).toEqual([])
})

it('keeps the invalid model directory and actual missing files, not the generic inventory', () => {
  const error = [
    "[Genie Error] Invalid ONNX model directory: 'shared-cache'",
    '====================================',
    'Missing base files: vits_fp16.bin',
    'A valid model folder must contain at least the following files.',
    '   - t2s_encoder_fp32.onnx',
  ].join('\n')

  expect(presentTtsFailure(error, true)).toEqual({
    key: 'settings.tts.status.modelFiles',
    detail: "[Genie Error] Invalid ONNX model directory: 'shared-cache'\n\nMissing base files: vits_fp16.bin",
  })
})

it('gives different next steps for missing Genie reference material and a remote failure', () => {
  expect(presentTtsFailure('TTS reference audio not found: sample.wav', true).key).toBe('settings.tts.status.referenceMissing')
  expect(presentTtsFailure('Service returned no audio', false).key).toBe('settings.tts.status.remoteFailed')
})
