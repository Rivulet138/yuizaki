import { computed, reactive } from 'vue'
import { useSettingsStore } from '@/state/settingsStore'
import { settingsClient } from '@/api/clients/settings-client'
import { jaJPOverrides } from './jaOverrides'
import { onboardingMessages } from './onboardingMessages'
import { proactiveMessages } from './proactiveMessages'
import { chatMessages } from './chatMessages'
import { deployMessages } from './deployMessages'
import { infrastructureMessages } from './infrastructureMessages'
import { connectorPaneMessages } from './connectorPaneMessages'
import { keyGapMessages } from './keyGapMessages'
import { pluginPanelMessages } from './pluginPanelMessages'
import { toolPanelMessages } from './toolPanelMessages'
import { governancePanelMessages } from './governancePanelMessages'
import { agentTracePanelMessages } from './agentTracePanelMessages'
import { petControlPanelMessages } from './petControlPanelMessages'
import { chatPanelMessages } from './chatPanelMessages'
import { promptAndPetPanelMessages } from './promptAndPetPanelMessages'
import { settingsSectionsMessages } from './settingsSectionsMessages'
import { memoryComponentsMessages } from './memoryComponentsMessages'
import { errorMessages } from './errorMessages'
import { appChromeMessages } from './appChromeMessages'
import { runtimeMessages } from './runtimeMessages'
import { memoryPanelMessages } from './memoryPanelMessages'
import { settingsPanelMessages } from './settingsPanelMessages'
import { promptDefaultsMessages } from './promptDefaultsMessages'
import { petEventMessages } from './petEventMessages'
import { baseStorageMessages } from './baseStorageMessages'
import { baseCommonMessages } from './baseCommonMessages'
import { baseWorkspaceMessages, browserPetMessages } from './baseWorkspaceMessages'
import { baseCompanionSurfaceMessages, baseCompanionHomeMessages } from './baseCompanionMessages'
import { baseShellMessages, baseNavigationMessages, baseI18nMessages } from './baseShellMessages'
import {
  baseSettingsActionMessages,
  baseSettingsAdminMessages,
  baseSettingsLabelMessages,
  baseSettingsStatusMessages,
  baseSettingsNavigationMessages,
} from './baseSettingsMessages'
import { baseAsrSettingsMessages, baseSvcSettingsMessages, baseTtsSettingsMessages } from './baseSpeechSettingsMessages'
import { baseLlmSettingsMessages } from './baseLlmSettingsMessages'
import { baseMemorySettingsMessages, baseSummarySettingsMessages } from './baseMemorySettingsMessages'

export type Locale = 'zh-CN' | 'en-US' | 'ja-JP'

type MessageParams = Record<string, string | number | boolean | null | undefined>

const STORAGE_KEY = 'yuizaki.locale'

// Keep spreads in registration order to preserve key insertion and override priority.
const messages = {
  'zh-CN': {
    ...deployMessages['zh-CN'],
    ...keyGapMessages['zh-CN'],
    ...pluginPanelMessages['zh-CN'],
    ...toolPanelMessages['zh-CN'],
    ...governancePanelMessages['zh-CN'],
    ...agentTracePanelMessages['zh-CN'],
    ...petControlPanelMessages['zh-CN'],
    ...chatPanelMessages['zh-CN'],
    ...promptAndPetPanelMessages['zh-CN'],
    ...settingsSectionsMessages['zh-CN'],
    ...memoryComponentsMessages['zh-CN'],
    ...errorMessages['zh-CN'],
    ...appChromeMessages['zh-CN'],
    ...runtimeMessages['zh-CN'],
    ...memoryPanelMessages['zh-CN'],
    ...settingsPanelMessages['zh-CN'],
    ...promptDefaultsMessages['zh-CN'],
    ...petEventMessages['zh-CN'],
    ...infrastructureMessages['zh-CN'],
    ...connectorPaneMessages['zh-CN'],
    ...chatMessages['zh-CN'],
    ...onboardingMessages['zh-CN'],
    ...proactiveMessages['zh-CN'],
    ...baseStorageMessages['zh-CN'],
    ...baseCommonMessages['zh-CN'],

    ...baseWorkspaceMessages['zh-CN'],
    ...baseCompanionSurfaceMessages['zh-CN'],

    ...baseShellMessages['zh-CN'],
    ...baseCompanionHomeMessages['zh-CN'],
    ...baseNavigationMessages['zh-CN'],

    ...baseI18nMessages['zh-CN'],

    ...baseSettingsAdminMessages['zh-CN'],
    ...baseAsrSettingsMessages['zh-CN'],
    ...baseSettingsLabelMessages['zh-CN'],
    ...baseLlmSettingsMessages['zh-CN'],
    ...baseMemorySettingsMessages['zh-CN'],
    ...baseSettingsStatusMessages['zh-CN'],
    ...baseSummarySettingsMessages['zh-CN'],
    ...baseSvcSettingsMessages['zh-CN'],
    ...baseSettingsNavigationMessages['zh-CN'],
    ...baseTtsSettingsMessages['zh-CN'],
  },
  'en-US': {
    ...baseSettingsActionMessages['en-US'],
    ...deployMessages['en-US'],
    ...keyGapMessages['en-US'],
    ...pluginPanelMessages['en-US'],
    ...toolPanelMessages['en-US'],
    ...governancePanelMessages['en-US'],
    ...agentTracePanelMessages['en-US'],
    ...petControlPanelMessages['en-US'],
    ...chatPanelMessages['en-US'],
    ...promptAndPetPanelMessages['en-US'],
    ...settingsSectionsMessages['en-US'],
    ...memoryComponentsMessages['en-US'],
    ...errorMessages['en-US'],
    ...appChromeMessages['en-US'],
    ...runtimeMessages['en-US'],
    ...memoryPanelMessages['en-US'],
    ...settingsPanelMessages['en-US'],
    ...promptDefaultsMessages['en-US'],
    ...petEventMessages['en-US'],
    ...infrastructureMessages['en-US'],
    ...connectorPaneMessages['en-US'],
    ...chatMessages['en-US'],
    ...onboardingMessages['en-US'],
    ...proactiveMessages['en-US'],
    ...baseStorageMessages['en-US'],
    ...baseCommonMessages['en-US'],

    ...baseWorkspaceMessages['en-US'],
    ...baseCompanionSurfaceMessages['en-US'],

    ...baseShellMessages['en-US'],
    ...baseCompanionHomeMessages['en-US'],
    ...baseNavigationMessages['en-US'],

    ...baseI18nMessages['en-US'],

    ...baseSettingsAdminMessages['en-US'],
    ...baseAsrSettingsMessages['en-US'],
    ...baseSettingsLabelMessages['en-US'],
    ...baseLlmSettingsMessages['en-US'],
    ...browserPetMessages['en-US'],
    ...baseMemorySettingsMessages['en-US'],
    ...baseSettingsStatusMessages['en-US'],
    ...baseSummarySettingsMessages['en-US'],
    ...baseSvcSettingsMessages['en-US'],
    ...baseSettingsNavigationMessages['en-US'],
    ...baseTtsSettingsMessages['en-US'],
  },
  'ja-JP': {
    ...deployMessages['ja-JP'],
    ...keyGapMessages['ja-JP'],
    ...pluginPanelMessages['ja-JP'],
    ...toolPanelMessages['ja-JP'],
    ...governancePanelMessages['ja-JP'],
    ...agentTracePanelMessages['ja-JP'],
    ...petControlPanelMessages['ja-JP'],
    ...chatPanelMessages['ja-JP'],
    ...promptAndPetPanelMessages['ja-JP'],
    ...settingsSectionsMessages['ja-JP'],
    ...memoryComponentsMessages['ja-JP'],
    ...errorMessages['ja-JP'],
    ...appChromeMessages['ja-JP'],
    ...runtimeMessages['ja-JP'],
    ...memoryPanelMessages['ja-JP'],
    ...settingsPanelMessages['ja-JP'],
    ...promptDefaultsMessages['ja-JP'],
    ...petEventMessages['ja-JP'],
    ...infrastructureMessages['ja-JP'],
    ...connectorPaneMessages['ja-JP'],
    ...chatMessages['ja-JP'],
    ...onboardingMessages['ja-JP'],
    ...proactiveMessages['ja-JP'],
    ...baseCommonMessages['ja-JP'],

    ...baseShellMessages['ja-JP'],
    ...baseNavigationMessages['ja-JP'],

    ...baseI18nMessages['ja-JP'],

    ...baseSettingsAdminMessages['ja-JP'],
    ...baseAsrSettingsMessages['ja-JP'],
    ...baseSettingsLabelMessages['ja-JP'],
    ...baseLlmSettingsMessages['ja-JP'],
    ...baseMemorySettingsMessages['ja-JP'],
    ...baseSettingsStatusMessages['ja-JP'],
    ...baseSummarySettingsMessages['ja-JP'],
    ...baseSvcSettingsMessages['ja-JP'],
    ...baseSettingsNavigationMessages['ja-JP'],
    ...baseTtsSettingsMessages['ja-JP'],
  },
} as const satisfies Record<Locale, Record<string, string>>

export type MessageKey = keyof typeof messages['zh-CN']

const resolvedMessages = {
  ...messages,
  'ja-JP': {
    ...baseStorageMessages['ja-JP'],
    ...messages['ja-JP'],
    ...jaJPOverrides,
  },
} as const satisfies Record<Locale, Record<string, string>>

const readStoredLocale = (): string => {
  if (typeof window === 'undefined') return ''
  return window.localStorage.getItem(STORAGE_KEY) || ''
}

export const normalizeLocale = (value?: string | null): Locale => {
  const raw = String(value || '').trim().toLowerCase()
  if (raw.startsWith('en')) return 'en-US'
  if (raw.startsWith('ja') || raw.startsWith('jp')) return 'ja-JP'
  return 'zh-CN'
}

const localeState = reactive<{ locale: Locale }>({
  locale: normalizeLocale(readStoredLocale()),
})

const applyLocale = (locale: Locale) => {
  localeState.locale = locale
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(STORAGE_KEY, locale)
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale
  }
}

applyLocale(localeState.locale)

export const currentLocale = computed(() => localeState.locale)

export const supportedLocales: Locale[] = ['zh-CN', 'en-US', 'ja-JP']

export const localeLabel = (locale: string): string => {
  const normalized = normalizeLocale(locale)
  if (normalized === 'en-US') return resolvedMessages[localeState.locale]['language.english']
  if (normalized === 'ja-JP') return resolvedMessages[localeState.locale]['language.japanese']
  return resolvedMessages[localeState.locale]['language.zh']
}

export const hasMessage = (key: string, locale: Locale = localeState.locale): key is MessageKey => {
  return Object.prototype.hasOwnProperty.call(resolvedMessages[locale], key)
}

/**
 * Read a message out of one locale table.
 *
 * `resolvedMessages` keeps literal types so `MessageKey` can be derived from it,
 * which means indexing it with a `Locale` union requires the key to exist in
 * *every* locale. The locales are deliberately partial (ja-JP ships far fewer
 * strings than zh-CN and relies on the zh fallback), so the table is widened for
 * the lookup itself: the runtime behaviour is unchanged, and a partial locale
 * stops being a type error.
 */
const messageTable = (locale: Locale): Record<string, string> => resolvedMessages[locale]

/**
 * Complete locale tables, for coverage tests and the inventory script.
 *
 * Exported as a widened record on purpose: the literal types behind
 * `resolvedMessages` exist so `MessageKey` can be derived, and a partial locale
 * would otherwise make indexing with a `Locale` union a type error.
 */
export const localeTables: Record<Locale, Record<string, string>> = resolvedMessages

export const t = (key: string, params?: MessageParams): string => {
  const locale = localeState.locale
  const message = messageTable(locale)[key] ?? messageTable('zh-CN')[key] ?? key

  if (!params) return message

  return Object.entries(params).reduce((text, [paramKey, value]) => {
    return text.split(`{${paramKey}}`).join(String(value ?? ''))
  }, message)
}

export const syncLocaleFromSettings = (value?: string | null): Locale => {
  const locale = normalizeLocale(value || readStoredLocale())
  applyLocale(locale)
  return locale
}

let localeSaveQueue: Promise<unknown> = Promise.resolve()
let localeSaveSequence = 0

export const setLocale = async (
  value: string,
  options: { persistSettings?: boolean } = {},
): Promise<Locale> => {
  const locale = normalizeLocale(value)
  applyLocale(locale)
  const settingsStore = useSettingsStore()
  settingsStore.state.system.language = locale

  if (options.persistSettings === false) return locale

  const requestId = ++localeSaveSequence
  const saving = localeSaveQueue.then(async () => {
    if (requestId !== localeSaveSequence) return
    await settingsClient.save({ system: { language: locale } })
  })
  localeSaveQueue = saving.catch(() => undefined)
  await saving

  return locale
}

export const useI18n = () => ({
  hasMessage,
  locale: currentLocale,
  localeLabel,
  normalizeLocale,
  setLocale,
  supportedLocales,
  syncLocaleFromSettings,
  t,
})
