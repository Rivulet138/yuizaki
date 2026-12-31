import { computed, reactive, ref } from 'vue'
import { useSettingsStore } from '@/state/settingsStore'
import { settingsClient } from '@/api/clients/settings-client'
import { coreMessages } from './coreMessages'
import type { Locale, LocaleMessages } from './message-types'

export type { Locale } from './message-types'
type MessageParams = Record<string, string | number | boolean | null | undefined>
const STORAGE_KEY = 'yuizaki.locale'
const tables: LocaleMessages = {
  'zh-CN': { ...coreMessages['zh-CN'] },
  'en-US': { ...coreMessages['en-US'] },
  'ja-JP': { ...coreMessages['ja-JP'] },
}
const messageRevision = ref(0)
const loadedGroups = new Set<string>()
const inFlightGroups = new Map<string, Promise<void>>()

const readStoredLocale = (): string => typeof window === 'undefined' ? '' : window.localStorage.getItem(STORAGE_KEY) || ''
export const normalizeLocale = (value?: string | null): Locale => {
  const raw = String(value || '').trim().toLowerCase()
  if (raw.startsWith('en')) return 'en-US'
  if (raw.startsWith('ja') || raw.startsWith('jp')) return 'ja-JP'
  return 'zh-CN'
}
const localeState = reactive<{ locale: Locale }>({ locale: normalizeLocale(readStoredLocale()) })
const applyLocale = (locale: Locale) => {
  localeState.locale = locale
  if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, locale)
  if (typeof document !== 'undefined') document.documentElement.lang = locale
}
applyLocale(localeState.locale)
export const currentLocale = computed(() => localeState.locale)
export const supportedLocales: Locale[] = ['zh-CN', 'en-US', 'ja-JP']
const messageTable = (locale: Locale): Record<string, string> => {
  void messageRevision.value
  return tables[locale]
}
export const localeTables: Record<Locale, Record<string, string>> = tables
export type MessageKey = string
export const hasMessage = (key: string, locale: Locale = localeState.locale): key is MessageKey =>
  Object.prototype.hasOwnProperty.call(messageTable(locale), key)
export const t = (key: string, params?: MessageParams): string => {
  const message = messageTable(localeState.locale)[key] ?? messageTable('zh-CN')[key] ?? key
  if (!params) return message
  return Object.entries(params).reduce((text, [paramKey, value]) => text.split(`{${paramKey}}`).join(String(value ?? '')), message)
}
export const localeLabel = (locale: string): string => {
  const normalized = normalizeLocale(locale)
  const key = normalized === 'en-US' ? 'language.english' : normalized === 'ja-JP' ? 'language.japanese' : 'language.zh'
  return t(key)
}

type MessageGroup = 'chat' | 'settings' | 'memory' | 'admin'
const panelMessageGroups: Record<string, MessageGroup> = {
  chat: 'chat',
  pet: 'chat',
  prompt: 'chat',
  settings: 'settings',
  i18n: 'settings',
  memory: 'memory',
  'persona-memory': 'memory',
  tool: 'admin',
  plugins: 'admin',
  infrastructure: 'admin',
  'agent-governance': 'admin',
  'agent-trace': 'admin',
}
const messageGroupLoaders: Record<MessageGroup, () => Promise<{ messages: LocaleMessages }>> = {
  chat: () => import('./panelGroups/chat'),
  settings: () => import('./panelGroups/settings'),
  memory: () => import('./panelGroups/memory'),
  admin: () => import('./panelGroups/admin'),
}
export const loadMessagesForPanel = async (panelId: string): Promise<void> => {
  const group = panelMessageGroups[panelId]
  if (!group || loadedGroups.has(group)) return
  const pending = inFlightGroups.get(group)
  if (pending) return pending
  const loading = messageGroupLoaders[group]().then(({ messages }) => {
    for (const locale of supportedLocales) Object.assign(tables[locale], messages[locale])
    loadedGroups.add(group)
    messageRevision.value += 1
  }).finally(() => inFlightGroups.delete(group))
  inFlightGroups.set(group, loading)
  return loading
}
export const loadAllMessages = async (): Promise<void> => {
  const { localeTables: full } = await import('./fullCatalog')
  for (const locale of supportedLocales) Object.assign(tables[locale], full[locale])
  messageRevision.value += 1
}
export const syncLocaleFromSettings = (value?: string | null): Locale => {
  const locale = normalizeLocale(value || readStoredLocale())
  applyLocale(locale)
  return locale
}
let localeSaveQueue: Promise<unknown> = Promise.resolve()
let localeSaveSequence = 0
export const setLocale = async (value: string, options: { persistSettings?: boolean } = {}): Promise<Locale> => {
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
export const useI18n = () => ({ hasMessage, locale: currentLocale, localeLabel, normalizeLocale, setLocale, supportedLocales, syncLocaleFromSettings, t })
