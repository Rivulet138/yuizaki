export type LlmRuntimeTagType = 'success' | 'warning' | 'info' | 'danger'

type Translate = (key: string) => string

export const buildLlmRuntimePresentation = (
  input: {
    applicationHint?: string
    applicationTag?: LlmRuntimeTagType | null
    loading: boolean
    error: string
    snapshot?: { available: boolean; preconnect_running?: boolean; last_preconnect_ok?: boolean | null } | null
  },
  translate: Translate,
): { label: string; tagType: LlmRuntimeTagType } => {
  const snapshot = input.snapshot
  const label = input.applicationHint || (input.loading
    ? translate('settings.llm.runtime.reading')
    : input.error
      ? translate('settings.llm.runtime.failed')
      : !snapshot
        ? translate('settings.llm.runtime.unread')
        : snapshot.preconnect_running
          ? translate('settings.llm.runtime.checking')
          : snapshot.available && snapshot.last_preconnect_ok !== false
            ? translate('settings.llm.runtime.ready')
            : translate('settings.llm.runtime.offline'))
  const tagType = input.applicationTag || (input.error || (snapshot && !snapshot.available)
    ? 'danger'
    : input.loading || snapshot?.preconnect_running
      ? 'warning'
      : snapshot?.available && snapshot.last_preconnect_ok !== false
        ? 'success'
        : 'info')
  return { label, tagType }
}

export const getLlmModelStatusLabel = (input: { loading: boolean; error: string; status: string }, translate: Translate): string => {
  if (input.loading) return translate('settings.llm.modelsReading')
  if (input.error) return input.error
  return input.status
}

export const buildLlmModelSelectOptions = (currentModel: string, discoveredModels: string[]): string[] => {
  const current = currentModel.trim()
  const options = [...discoveredModels]
  if (current && !options.includes(current)) options.unshift(current)
  return options
}
