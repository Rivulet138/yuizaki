import { chatMessages } from '../chatMessages'
import { chatPanelMessages } from '../chatPanelMessages'
import { petControlPanelMessages } from '../petControlPanelMessages'
import { promptAndPetPanelMessages } from '../promptAndPetPanelMessages'
import { proactiveMessages } from '../proactiveMessages'
import { petEventMessages } from '../petEventMessages'
import type { LocaleMessages } from '../message-types'
const groups = [chatMessages, chatPanelMessages, petControlPanelMessages, promptAndPetPanelMessages, proactiveMessages, petEventMessages]
export const messages: LocaleMessages = Object.fromEntries(['zh-CN', 'en-US', 'ja-JP'].map(locale => [locale, Object.assign({}, ...groups.map(group => group[locale as keyof typeof group]))])) as LocaleMessages
