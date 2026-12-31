import { onboardingMessages } from './onboardingMessages'
import { errorMessages } from './errorMessages'
import { appChromeMessages } from './appChromeMessages'
import { runtimeMessages } from './runtimeMessages'
import { keyGapMessages } from './keyGapMessages'
import { promptDefaultsMessages } from './promptDefaultsMessages'
import { baseStorageMessages } from './baseStorageMessages'
import { baseCommonMessages } from './baseCommonMessages'
import { baseWorkspaceMessages, browserPetMessages } from './baseWorkspaceMessages'
import { baseCompanionSurfaceMessages, baseCompanionHomeMessages } from './baseCompanionMessages'
import { baseShellMessages, baseNavigationMessages, baseI18nMessages } from './baseShellMessages'
import { jaShellAndWorkspaceOverrides, jaNavigationOverrides } from './jaShellOverrides'
import { jaCompanionOverrides } from './jaCompanionOverrides'
import type { LocaleMessages } from './message-types'

// These messages are required to paint the shell, onboarding gate, sidebar and
// workspace context. Domain-specific copy is registered by the route loader.
export const coreMessages: LocaleMessages = {
  'zh-CN': {
    ...keyGapMessages['zh-CN'], ...errorMessages['zh-CN'], ...appChromeMessages['zh-CN'],
    ...runtimeMessages['zh-CN'], ...promptDefaultsMessages['zh-CN'], ...onboardingMessages['zh-CN'],
    ...baseStorageMessages['zh-CN'], ...baseCommonMessages['zh-CN'], ...baseWorkspaceMessages['zh-CN'],
    ...browserPetMessages['zh-CN'], ...baseCompanionSurfaceMessages['zh-CN'], ...baseCompanionHomeMessages['zh-CN'],
    ...baseShellMessages['zh-CN'], ...baseNavigationMessages['zh-CN'], ...baseI18nMessages['zh-CN'],
  },
  'en-US': {
    ...keyGapMessages['en-US'], ...errorMessages['en-US'], ...appChromeMessages['en-US'],
    ...runtimeMessages['en-US'], ...promptDefaultsMessages['en-US'], ...onboardingMessages['en-US'],
    ...baseStorageMessages['en-US'], ...baseCommonMessages['en-US'], ...baseWorkspaceMessages['en-US'],
    ...browserPetMessages['en-US'], ...baseCompanionSurfaceMessages['en-US'], ...baseCompanionHomeMessages['en-US'],
    ...baseShellMessages['en-US'], ...baseNavigationMessages['en-US'], ...baseI18nMessages['en-US'],
  },
  'ja-JP': {
    ...keyGapMessages['ja-JP'], ...errorMessages['ja-JP'], ...appChromeMessages['ja-JP'],
    ...runtimeMessages['ja-JP'], ...promptDefaultsMessages['ja-JP'], ...onboardingMessages['ja-JP'],
    ...baseStorageMessages['ja-JP'], ...baseCommonMessages['ja-JP'], ...baseWorkspaceMessages['ja-JP'],
    ...browserPetMessages['ja-JP'], ...baseCompanionSurfaceMessages['ja-JP'], ...baseCompanionHomeMessages['ja-JP'],
    ...baseShellMessages['ja-JP'], ...baseNavigationMessages['ja-JP'], ...baseI18nMessages['ja-JP'],
    ...jaShellAndWorkspaceOverrides['ja-JP'], ...jaNavigationOverrides['ja-JP'], ...jaCompanionOverrides['ja-JP'],
  },
}
