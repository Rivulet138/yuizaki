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
  const { snapshot } = input
  const show = (status: string, tagType: LlmRuntimeTagType) => ({ label: translate(`settings.llm.runtime.${status}`), tagType })
  if (input.applicationHint && input.applicationTag) return { label: input.applicationHint, tagType: input.applicationTag }
  if (input.loading) return show('reading', 'warning')
  if (input.error) return show('failed', 'danger')
  if (!snapshot) return show('unread', 'info')
  if (snapshot.preconnect_running) return show('checking', 'warning')
  if (!snapshot.available || snapshot.last_preconnect_ok === false) return show('offline', 'danger')
  if (snapshot.last_preconnect_ok === true) return show('ready', 'success')
  return show('unverified', 'info')
}

export const getLlmModelStatusLabel = (input: { loading: boolean; error: string; status: string }, translate: Translate): string => {
  if (input.loading) return translate('settings.llm.modelsReading')
  if (input.error) return translate('settings.llm.modelsFailed')
  return input.status
}

export const buildLlmModelSelectOptions = (currentModel: string, discoveredModels: string[]): string[] => {
  const current = currentModel.trim()
  const options = [...discoveredModels]
  if (current && !options.includes(current)) options.unshift(current)
  return options
}
