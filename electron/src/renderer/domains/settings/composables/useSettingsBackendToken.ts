import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { t } from '@/i18n'
import { settingsClient, type BackendTokenMutationResponse, type BackendTokenStatusResponse } from '@/api/clients/settings-client'
import { useDomainRequest } from '@/shared/composables/useDomainRequest'

export const useSettingsBackendToken = () => {
  const backendTokenInput = ref('')
  const backendTokenStatus = ref<BackendTokenStatusResponse | null>(null)
  const backendTokenStatusRequest = useDomainRequest<BackendTokenStatusResponse>()
  const backendTokenMutationRequest = useDomainRequest<BackendTokenMutationResponse>()
  const backendTokenConfigured = computed(() => Boolean(backendTokenStatus.value?.hasToken))
  const backendTokenRequiresRestart = computed(() => Boolean(backendTokenStatus.value?.requiresRestart))
  const backendTokenBusy = computed(() => backendTokenStatusRequest.loading || backendTokenMutationRequest.loading)
  const backendTokenPreview = computed(() => {
    const status = backendTokenStatus.value
    if (!status) return ''
    return status.requiresRestart
      ? status.storedTokenPreview || status.tokenPreview
      : status.tokenPreview
  })
  const backendTokenSourceLabel = computed(() => {
    const source = backendTokenStatus.value?.source
    return source ? t(`settings.backendToken.source.${source}`) : t('i18n.unknown')
  })
  const refreshBackendTokenStatus = async () => {
    const result = await backendTokenStatusRequest.execute(() => settingsClient.backendTokenStatus())
    if (result) {
      backendTokenStatus.value = result
    }
    return result
  }

  const saveBackendToken = async () => {
    const token = backendTokenInput.value.trim()
    if (backendTokenMutationRequest.loading) return
    if (!token) {
      ElMessage.warning(t('settings.messages.backendTokenRequired'))
      return
    }

    const result = await backendTokenMutationRequest.execute(() => settingsClient.setBackendToken(token))
    if (!result?.ok) {
      ElMessage.error(backendTokenMutationRequest.error || t('common.error.unknown'))
      return
    }

    if (backendTokenInput.value.trim() === token) backendTokenInput.value = ''
    const status = await refreshBackendTokenStatus()
    if (!status) {
      ElMessage.warning(t('settings.messages.readbackFailed'))
      return
    }
    ElMessage.success(result.requiresRestart ? t('settings.messages.backendTokenSavedRestart') : t('settings.messages.backendTokenSaved'))
  }

  const resetBackendToken = async () => {
    if (backendTokenMutationRequest.loading) return
    const inputBefore = backendTokenInput.value
    try {
      await ElMessageBox.confirm(
        t('settings.confirm.resetBackendTokenMessage'),
        t('settings.confirm.resetBackendTokenTitle'),
        {
          confirmButtonText: t('settings.backendToken.reset'),
          cancelButtonText: t('common.cancel'),
          type: 'warning',
        },
      )
    } catch {
      return
    }

    if (backendTokenMutationRequest.loading) return
    const result = await backendTokenMutationRequest.execute(() => settingsClient.resetBackendToken())
    if (!result?.ok) {
      ElMessage.error(backendTokenMutationRequest.error || t('common.error.unknown'))
      return
    }

    if (backendTokenInput.value === inputBefore) backendTokenInput.value = ''
    const status = await refreshBackendTokenStatus()
    if (!status) {
      ElMessage.warning(t('settings.messages.readbackFailed'))
      return
    }
    ElMessage.success(result.requiresRestart ? t('settings.messages.backendTokenResetRestart') : t('settings.messages.backendTokenReset'))
  }

  return {
    backendTokenInput,
    backendTokenStatus,
    backendTokenStatusRequest,
    backendTokenMutationRequest,
    backendTokenConfigured,
    backendTokenRequiresRestart,
    backendTokenBusy,
    backendTokenPreview,
    backendTokenSourceLabel,
    refreshBackendTokenStatus,
    saveBackendToken,
    resetBackendToken,
  }
}
