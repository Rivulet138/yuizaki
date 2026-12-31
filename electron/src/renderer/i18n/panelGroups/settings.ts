import { deployMessages } from '../deployMessages'
import { settingsSectionsMessages } from '../settingsSectionsMessages'
import { settingsPanelMessages } from '../settingsPanelMessages'
import { baseSettingsActionMessages, baseSettingsAdminMessages, baseSettingsLabelMessages, baseSettingsStatusMessages, baseSettingsNavigationMessages } from '../baseSettingsMessages'
import { baseAsrSettingsMessages, baseSvcSettingsMessages, baseTtsSettingsMessages } from '../baseSpeechSettingsMessages'
import { baseLlmSettingsMessages } from '../baseLlmSettingsMessages'
import { baseMemorySettingsMessages, baseSummarySettingsMessages } from '../baseMemorySettingsMessages'
import { jaSettingsOverrides } from '../jaSettingsOverrides'
import type { LocaleMessages } from '../message-types'
const groups = [deployMessages, settingsSectionsMessages, settingsPanelMessages, baseSettingsActionMessages, baseSettingsAdminMessages, baseSettingsLabelMessages, baseSettingsStatusMessages, baseSettingsNavigationMessages, baseAsrSettingsMessages, baseSvcSettingsMessages, baseTtsSettingsMessages, baseLlmSettingsMessages, baseMemorySettingsMessages, baseSummarySettingsMessages]
export const messages: LocaleMessages = Object.fromEntries(['zh-CN', 'en-US', 'ja-JP'].map(locale => [locale, Object.assign({}, ...groups.map(group => group[locale as keyof typeof group]), locale === 'ja-JP' ? jaSettingsOverrides['ja-JP'] : {})])) as LocaleMessages
