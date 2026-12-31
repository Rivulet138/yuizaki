import { infrastructureMessages } from '../infrastructureMessages'
import { pluginPanelMessages } from '../pluginPanelMessages'
import { toolPanelMessages } from '../toolPanelMessages'
import { governancePanelMessages } from '../governancePanelMessages'
import { agentTracePanelMessages } from '../agentTracePanelMessages'
import type { LocaleMessages } from '../message-types'
const groups = [infrastructureMessages, pluginPanelMessages, toolPanelMessages, governancePanelMessages, agentTracePanelMessages]
export const messages: LocaleMessages = Object.fromEntries(['zh-CN', 'en-US', 'ja-JP'].map(locale => [locale, Object.assign({}, ...groups.map(group => group[locale as keyof typeof group]))])) as LocaleMessages
