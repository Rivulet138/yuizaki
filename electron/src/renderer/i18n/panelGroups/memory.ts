import { memoryComponentsMessages } from '../memoryComponentsMessages'
import { memoryPanelMessages } from '../memoryPanelMessages'
import { petRelationshipHistoryMessages } from '../petRelationshipHistoryMessages'
import type { LocaleMessages } from '../message-types'
const groups = [memoryComponentsMessages, memoryPanelMessages, petRelationshipHistoryMessages]
export const messages: LocaleMessages = Object.fromEntries(['zh-CN', 'en-US', 'ja-JP'].map(locale => [locale, Object.assign({}, ...groups.map(group => group[locale as keyof typeof group]))])) as LocaleMessages
