import { computed, ref, watch } from 'vue'
import { t } from '@/i18n'
import { i18nClient } from '@/api/client'
import { usePanelLifecycle } from '@/app/composables/usePanelLifecycle'
import { describeFailure } from '@/shared/errors/describe-error'

export function useI18nDiagnostics() {
  const loading = ref(false)
  const locales = ref<string[]>([])
  const localeNames = ref<Record<string, string>>({})
  const currentLocale = ref('')
  const selectedLocale = ref('')
  const loadError = ref('')
  const messages = ref<Record<string, unknown>>({})
  const dictionaryOpen = ref(false)
  const dictionaryLoading = ref(false)
  const dictionaryError = ref('')
  const messageKey = ref('')
  const lastLookup = ref('')
  const lookupFailed = ref(false)
  const lookupErrorDetail = ref('')
  const lookupKind = ref<'message' | 'error' | ''>('')
  let localeSequence = 0
  let dictionarySequence = 0
  let lookupSequence = 0

  const messagesPreview = computed(() => JSON.stringify(messages.value, null, 2))
  const backendLocaleLabel = (locale: string) => localeNames.value[locale] ? `${localeNames.value[locale]} · ${locale}` : locale

  const loadMessages = async () => {
    const requestId = ++dictionarySequence
    messages.value = {}
    dictionaryError.value = ''
    dictionaryLoading.value = Boolean(active.value && dictionaryOpen.value && selectedLocale.value)
    if (!dictionaryLoading.value) return
    try {
      const result = await i18nClient.messages(selectedLocale.value)
      if (requestId === dictionarySequence) messages.value = result.messages
    } catch (error) {
      if (requestId === dictionarySequence) dictionaryError.value = describeFailure(error, t('misc.backendDiagnosticsLoadFailed'))
    } finally {
      if (requestId === dictionarySequence) dictionaryLoading.value = false
    }
  }

  const setDictionaryOpen = (open: boolean) => {
    if (dictionaryOpen.value === open) return
    dictionaryOpen.value = open
    return loadMessages()
  }

  const loadAll = async () => {
    if (!active.value || loading.value) return
    const requestId = ++localeSequence
    loading.value = true
    loadError.value = ''
    try {
      const result = await i18nClient.locales()
      if (requestId !== localeSequence) return
      locales.value = result.available
      localeNames.value = result.localeNames
      currentLocale.value = result.current
      if (!result.available.includes(selectedLocale.value)) selectedLocale.value = result.current
      else void loadMessages()
    } catch (error) {
      if (requestId === localeSequence) loadError.value = describeFailure(error, t('misc.backendDiagnosticsLoadFailed'))
    } finally {
      if (requestId === localeSequence) loading.value = false
    }
  }

  const invalidateLookup = () => {
    lookupSequence += 1
    lookupKind.value = ''
    lastLookup.value = ''
    lookupFailed.value = false
    lookupErrorDetail.value = ''
  }

  const lookup = async (kind: 'message' | 'error') => {
    const key = messageKey.value.trim()
    if (!active.value || !key) return
    const requestedLocale = selectedLocale.value || currentLocale.value || undefined
    invalidateLookup()
    const requestId = lookupSequence
    lookupKind.value = kind
    try {
      const result = kind === 'message'
        ? await i18nClient.message(key, requestedLocale)
        : await i18nClient.errorMessage(key, requestedLocale)
      if (requestId === lookupSequence) lastLookup.value = result.message
    } catch (error) {
      if (requestId !== lookupSequence) return
      lastLookup.value = t(kind === 'message' ? 'misc.translationLookupFailed' : 'misc.errorMessageLookupFailed')
      lookupErrorDetail.value = describeFailure(error, lastLookup.value)
      lookupFailed.value = true
    } finally {
      if (requestId === lookupSequence) lookupKind.value = ''
    }
  }

  watch(selectedLocale, () => { void loadMessages() }, { flush: 'sync' })
  watch([messageKey, selectedLocale, currentLocale], invalidateLookup, { flush: 'sync' })
  const { active } = usePanelLifecycle(loadAll, () => {
    localeSequence += 1
    dictionarySequence += 1
    loading.value = false
    dictionaryLoading.value = false
    invalidateLookup()
  })

  return {
    loading, locales, currentLocale, selectedLocale, messages, messageKey, lastLookup, lookupFailed, lookupErrorDetail, loadError,
    dictionaryLoading, dictionaryError, lookupKind, messagesPreview, backendLocaleLabel, loadAll, setDictionaryOpen,
    lookupMessage: () => lookup('message'), lookupError: () => lookup('error'),
  }
}
