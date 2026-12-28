const knownSections = new Set(['llm', 'asr', 'tts', 'svc', 'summary', 'memory'])
const knownAsrProviders = new Set([
  'sensevoice-service',
  'funasr-service',
  'openai-compatible',
  'sherpa-onnx',
  'sherpa-onnx-online',
  'sensevoice-local',
])

export const runtimeSectionLabel = (section: string, translate: (key: string) => string): string =>
  translate(knownSections.has(section) ? `settings.status.section.${section}` : 'settings.status.section.unknown')

export const asrProviderLabel = (provider: string, translate: (key: string) => string): string =>
  translate(knownAsrProviders.has(provider) ? `settings.asr.providerName.${provider}` : 'settings.asr.providerUnknown')
