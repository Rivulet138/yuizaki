import { computed, type Ref } from 'vue'
import { systemClient } from '@/api/clients/system-client'
import { describeFailure } from '@/shared/errors/describe-error'
import { buildTwitchClearConfigPayload, buildTwitchConfigPayload } from '../streamConfig'

type TwitchConfigStatus = Awaited<ReturnType<typeof systemClient.twitchConfig>>
type DraftFields = Record<string, Ref<string>>

interface TwitchConfigState {
  status: Ref<TwitchConfigStatus | null>
  provider: Ref<string>
  probing: Ref<boolean>
  saving: Ref<boolean>
  drafts: DraftFields
  actionResult: Ref<string>
}

interface TwitchConfigDependencies {
  state: TwitchConfigState
  beginListRead: (source: string) => () => boolean
  listSucceeded: (source: string) => void
  listFailed: (source: string, error: unknown) => void
  loadStream: () => Promise<void>
  translate: (key: string, params?: Record<string, unknown>) => string
  describeFailure: typeof describeFailure
  notify: {
    warning: (message: string) => void
    info: (message: string) => void
    success: (message: string) => void
    error: (message: string) => void
  }
}

export const useTwitchConfig = (deps: TwitchConfigDependencies) => {
  const state = deps.state
  const t = deps.translate

  const configPayload = () => buildTwitchConfigPayload({
    ...Object.fromEntries(Object.entries(state.drafts).map(([key, field]) => [key, field.value])),
    subscriptionProvider: state.provider.value,
  })

  const statusText = computed(() => {
    const status = state.status.value
    if (!status) return t('tools.stream.twitchStatusFailed')
    if (!status.secureStorageAvailable) return t('tools.stream.twitchStatusUnavailable')
    const configured = Object.entries(status.configured).filter(([, value]) => value).map(([key]) => key)
    return configured.length
      ? t('tools.stream.twitchStatusSaved', { count: configured.length })
      : t('tools.stream.twitchStatusUnconfigured')
  })

  async function loadConfigStatus() {
    const isCurrent = deps.beginListRead('twitch')
    const providerBefore = state.provider.value
    try {
      const result = await systemClient.twitchConfig()
      if (!isCurrent()) return
      deps.listSucceeded('twitch')
      state.status.value = result
      if (providerBefore === 'none' && state.provider.value === providerBefore) {
        state.provider.value = result.subscriptionProvider === 'twitch-helix'
          ? 'helix'
          : result.subscriptionProvider || 'none'
      }
      if (!result.secureStorageAvailable) deps.notify.warning(t('tools.stream.secureStoreUnavailable'))
    } catch (error) {
      if (!isCurrent()) return
      deps.listFailed('twitch', error)
    }
  }

  async function probeConfig() {
    state.probing.value = true
    try {
      const result = await systemClient.probeTwitch()
      if (result.ok !== true) {
        deps.notify.warning(String(result.error || t('tools.stream.twitchProbeFailed')))
        return
      }
      const configured = result.configured as Record<string, unknown> | undefined
      const ready = configured && Object.values(configured).filter(Boolean).length
      deps.notify.info(t('tools.stream.twitchProbeDone', { count: ready || 0 }))
    } catch (error) {
      const message = deps.describeFailure(error, t('tools.log.unknownError'))
      deps.notify.error(t('tools.stream.twitchProbeError', { message }))
    } finally {
      state.probing.value = false
    }
  }

  async function saveConfig() {
    if (state.saving.value) return
    const submitted = configPayload()
    state.saving.value = true
    try {
      const result = await systemClient.updateTwitchConfig(submitted)
      if (result.ok !== true) {
        deps.notify.warning(String(result.error || t('tools.stream.twitchSaveNotApplied')))
        return
      }
      for (const [key, field] of Object.entries(state.drafts)) {
        if (field.value.trim() === submitted[key]) field.value = ''
      }
      state.actionResult.value = t('tools.recovery.twitchSaved')
      deps.notify.success(state.actionResult.value)
      await Promise.allSettled([deps.loadStream(), loadConfigStatus()])
      await probeConfig()
    } catch (error) {
      const message = deps.describeFailure(error, t('tools.log.unknownError'))
      deps.notify.error(t('tools.stream.twitchSaveError', { message }))
    } finally {
      state.saving.value = false
    }
  }

  async function clearConfig() {
    if (state.saving.value) return
    state.saving.value = true
    try {
      const result = await systemClient.updateTwitchConfig(buildTwitchClearConfigPayload())
      if (result.ok !== true) {
        deps.notify.warning(String(result.error || t('tools.stream.twitchClearNotApplied')))
        return
      }
      await Promise.all([deps.loadStream(), loadConfigStatus()])
      deps.notify.success(t('tools.stream.twitchCleared'))
    } catch (error) {
      const message = deps.describeFailure(error, t('tools.log.unknownError'))
      deps.notify.error(t('tools.stream.twitchClearError', { message }))
    } finally {
      state.saving.value = false
    }
  }

  return { statusText, configPayload, loadConfigStatus, probeConfig, saveConfig, clearConfig }
}
