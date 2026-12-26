export type SettingsSaveAlertType = 'success' | 'warning' | 'info' | 'error'
type Translate = (key: string, values?: Record<string, string>) => string

export type SettingsSavePresentationInput = {
  sending: boolean
  pending: boolean
  readbackFailed: boolean
  failedPatch: boolean
  saveError: string
  runtimeStatusError: boolean
  runtimeFailedSections: string[]
  runtimePendingSections: string[]
  appliedSections: string[]
  lastSavedAt: string
}

export const buildSettingsSavePresentation = (
  input: SettingsSavePresentationInput,
  translate: Translate,
): { type: SettingsSaveAlertType; label: string; detail: string } => {
  const busy = input.sending || input.pending
  const type: SettingsSaveAlertType = busy
    ? 'warning'
    : input.failedPatch || input.saveError || input.runtimeFailedSections.length || input.runtimeStatusError
      ? 'error'
      : input.runtimePendingSections.length
        ? 'warning'
        : input.lastSavedAt
          ? 'success'
          : 'info'
  const label = input.sending
    ? translate('settings.status.saving')
    : input.pending
      ? translate('settings.status.pending')
      : input.readbackFailed || input.failedPatch || input.saveError
        ? translate(input.readbackFailed ? 'settings.status.readbackFailed' : 'settings.status.saveFailed')
        : input.lastSavedAt
          ? translate('settings.status.saved')
          : ''
  const detail = input.sending
    ? translate(input.pending ? 'settings.status.savingQueued' : 'settings.status.savingShort')
    : input.pending
      ? translate('settings.status.pendingDetail')
      : input.readbackFailed
        ? translate('settings.messages.readbackFailed')
        : input.failedPatch
          ? translate('settings.status.retrySaveDetail')
          : input.saveError
            ? input.saveError
            : input.runtimeStatusError
              ? translate('settings.status.runtimeUnknown')
              : input.runtimeFailedSections.length
                ? translate('settings.status.runtimeFailed', { items: input.runtimeFailedSections.join(' / ') })
                : input.runtimePendingSections.length
                  ? translate('settings.status.runtimePending', { items: input.runtimePendingSections.join(' / ') })
                  : input.appliedSections.length
                    ? translate('settings.status.serviceApplied', { items: input.appliedSections.join(' / ') })
                    : input.lastSavedAt
                      ? translate('settings.status.recent', { time: input.lastSavedAt })
                      : ''
  return { type, label, detail }
}
