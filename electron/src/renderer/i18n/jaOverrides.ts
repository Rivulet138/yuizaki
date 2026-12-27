import { jaShellAndWorkspaceOverrides, jaNavigationOverrides } from './jaShellOverrides'
import { jaCompanionOverrides } from './jaCompanionOverrides'
import { jaSettingsOverrides } from './jaSettingsOverrides'

export const jaJPOverrides = {
  ...jaShellAndWorkspaceOverrides['ja-JP'],
  ...jaCompanionOverrides['ja-JP'],
  ...jaNavigationOverrides['ja-JP'],
  ...jaSettingsOverrides['ja-JP'],
} as const
