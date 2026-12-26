import { computed, type Ref } from 'vue'
import { systemClient } from '@/api/client'
import type { StreamObsProfile } from '../../../../shared/capability'
import { describeFailure } from '@/shared/errors/describe-error'
import { buildObsConfigPayload, buildStreamModerationPayload, countModerationTerms } from '../streamConfig'

interface StreamControlsState {
  actionResult: Ref<string>
  obsEndpoint: Ref<string>
  obsPassword: Ref<string>
  obsAllowRemote: Ref<boolean>
  obsProfileDraft: Ref<string>
  configuringObs: Ref<boolean>
  obsProfiles: Ref<StreamObsProfile[]>
  obsCurrentProfile: Ref<string>
  loadingObsProfiles: Ref<boolean>
  streamLoadError: Ref<string>
  moderationLoading: Ref<boolean>
  moderationEnabled: Ref<boolean>
  moderationTerms: Ref<string>
  moderationSlowModeSeconds: Ref<number>
  moderationMaxMessagesPerMinute: Ref<number>
}

interface StreamControlsDependencies {
  state: StreamControlsState
  beginListRead: (source: string) => () => boolean
  listSucceeded: (source: string) => void
  listFailed: (source: string, error: unknown) => void
  loadStream: () => Promise<void>
  probeStream: () => Promise<void>
  previewStream: (kind: string, params?: Record<string, unknown>) => Promise<void>
  translate: (key: string, params?: Record<string, unknown>) => string
  notify: {
    warning: (message: string) => void
    success: (message: string) => void
    error: (message: string) => void
  }
}

export function useStreamControls(deps: StreamControlsDependencies) {
  const state = deps.state
  const t = deps.translate

  const moderationSummary = computed(() => {
    if (!state.moderationEnabled.value) return t('tools.state.closed')
    const terms = countModerationTerms(state.moderationTerms.value)
    const slow = state.moderationSlowModeSeconds.value > 0
      ? t('tools.stream.moderationSlow', { seconds: state.moderationSlowModeSeconds.value })
      : t('tools.stream.moderationNoSlow')
    return t('tools.stream.moderationSummary', {
      terms,
      slow,
      rate: state.moderationMaxMessagesPerMinute.value,
    })
  })

  async function configureObs() {
    if (state.configuringObs.value) return
    const submittedPassword = state.obsPassword.value
    state.configuringObs.value = true
    state.streamLoadError.value = ''
    try {
      await systemClient.configureObs(buildObsConfigPayload({
        endpoint: state.obsEndpoint.value,
        password: state.obsPassword.value,
        allowRemote: state.obsAllowRemote.value,
      }))
      if (state.obsPassword.value === submittedPassword) state.obsPassword.value = ''
      state.actionResult.value = t('tools.recovery.obsSaved')
      deps.notify.success(state.actionResult.value)
      await Promise.allSettled([deps.loadStream()])
      await deps.probeStream()
    } catch (error) {
      const message = describeFailure(error, t('tools.log.unknownError'))
      deps.notify.error(t('tools.stream.obsConfigureError', { message }))
    } finally {
      state.configuringObs.value = false
    }
  }

  async function clearObsPassword() {
    if (state.configuringObs.value) return
    state.configuringObs.value = true
    try {
      await systemClient.configureObs(buildObsConfigPayload({
        endpoint: state.obsEndpoint.value,
        allowRemote: state.obsAllowRemote.value,
        clearPassword: true,
      }))
      state.obsPassword.value = ''
      await deps.loadStream()
      deps.notify.success(t('tools.stream.obsPasswordCleared'))
    } catch (error) {
      const message = describeFailure(error, t('tools.log.unknownError'))
      deps.notify.error(t('tools.stream.obsPasswordClearError', { message }))
    } finally {
      state.configuringObs.value = false
    }
  }

  async function saveModeration() {
    if (state.moderationLoading.value) return
    state.moderationLoading.value = true
    try {
      const result = await systemClient.updateStreamModeration(buildStreamModerationPayload({
        enabled: state.moderationEnabled.value,
        terms: state.moderationTerms.value,
        slowModeSeconds: state.moderationSlowModeSeconds.value,
        maxMessagesPerMinute: state.moderationMaxMessagesPerMinute.value,
      }))
      if (!result.ok) {
        deps.notify.warning(t('tools.stream.moderationNotUpdated'))
        return
      }
      await deps.loadStream()
      deps.notify.success(t('tools.stream.moderationSaved'))
    } catch (error) {
      const message = describeFailure(error, t('tools.log.unknownError'))
      deps.notify.error(t('tools.stream.moderationError', { message }))
    } finally {
      state.moderationLoading.value = false
    }
  }

  async function loadObsProfiles() {
    const isCurrent = deps.beginListRead('obs')
    state.loadingObsProfiles.value = true
    state.streamLoadError.value = ''
    try {
      const result = await systemClient.obsProfiles()
      if (!isCurrent()) return
      deps.listSucceeded('obs')
      state.obsProfiles.value = (result.profiles || []).filter((profile) => (
        typeof profile?.profileName === 'string' && profile.profileName.trim()
      ))
      state.obsCurrentProfile.value = typeof result.currentProfileName === 'string' ? result.currentProfileName : ''
      if (!state.obsProfileDraft.value && state.obsCurrentProfile.value) {
        state.obsProfileDraft.value = state.obsCurrentProfile.value
      }
      if (result.ok) deps.notify.success(t('tools.stream.obsProfilesLoaded', { count: state.obsProfiles.value.length }))
      else deps.notify.warning(result.error || t('tools.stream.obsProfilesFailed'))
    } catch (error) {
      if (!isCurrent()) return
      deps.listFailed('obs', error)
      const message = describeFailure(error, t('tools.log.unknownError'))
      deps.notify.error(t('tools.stream.obsProfilesError', { message }))
    } finally {
      if (isCurrent()) state.loadingObsProfiles.value = false
    }
  }

  async function previewObsProfileSwitch() {
    const profileName = state.obsProfileDraft.value.trim()
    if (!profileName) return
    await deps.previewStream('stream.profile_switch', { profileName })
  }

  return {
    moderationSummary,
    configureObs,
    clearObsPassword,
    saveModeration,
    loadObsProfiles,
    previewObsProfileSwitch,
  }
}
