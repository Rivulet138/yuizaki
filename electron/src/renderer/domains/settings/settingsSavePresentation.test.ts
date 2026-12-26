import { describe, expect, it } from 'vitest'
import { buildSettingsSavePresentation } from './settingsSavePresentation'

const translate = (key: string, values?: Record<string, string>) => values ? `${key}:${values.items ?? values.time ?? ''}` : key
const empty = { sending: false, pending: false, readbackFailed: false, failedPatch: false, saveError: '', runtimeStatusError: false, runtimeFailedSections: [], runtimePendingSections: [], appliedSections: [], lastSavedAt: '' }

describe('settings save presentation', () => {
  it('preserves busy, failure, and success priorities', () => {
    expect(buildSettingsSavePresentation({ ...empty, sending: true, pending: true }, translate)).toEqual({ type: 'warning', label: 'settings.status.saving', detail: 'settings.status.savingQueued' })
    expect(buildSettingsSavePresentation({ ...empty, readbackFailed: true, failedPatch: true }, translate)).toEqual({ type: 'error', label: 'settings.status.readbackFailed', detail: 'settings.messages.readbackFailed' })
    expect(buildSettingsSavePresentation({ ...empty, lastSavedAt: 'now' }, translate)).toEqual({ type: 'success', label: 'settings.status.saved', detail: 'settings.status.recent:now' })
  })

  it('shows runtime pending and applied details after save state', () => {
    expect(buildSettingsSavePresentation({ ...empty, runtimePendingSections: ['tts'] }, translate)).toEqual({ type: 'warning', label: '', detail: 'settings.status.runtimePending:tts' })
    expect(buildSettingsSavePresentation({ ...empty, appliedSections: ['llm'] }, translate).detail).toBe('settings.status.serviceApplied:llm')
  })
})
