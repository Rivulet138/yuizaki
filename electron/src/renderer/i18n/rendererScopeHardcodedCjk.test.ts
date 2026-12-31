import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { localeTables } from './fullCatalog'

const source = (relativePath: string) => readFileSync(resolve(import.meta.dirname, '..', relativePath), 'utf8')

describe('renderer CJK scope localization', () => {
  it('uses existing locale keys for the localized settings labels', () => {
    const settingsPanel = source('domains/settings/views/SettingsPanel.vue')
    expect(settingsPanel).toContain("t('settings.llm.profileTitle')")
    expect(settingsPanel).toContain("'settings.llm.addProfile'")
    expect(settingsPanel).toContain("t('settings.llm.chooseProfilePreset')")
    expect(settingsPanel).toContain("t('workspaceDrawer.capabilities.profileModel')")
    expect(settingsPanel).toContain("t('shell.retry')")
    expect(settingsPanel).not.toContain('模型档案')
    expect(settingsPanel).not.toContain('连接失败重试次数')

    const workspaceStore = source('stores/workspaceStore.ts')
    expect(workspaceStore).toContain("t('shell.workspaceSave.conflict')")
    expect(workspaceStore).toContain("t('shell.workspaceSave.failed')")
    expect(workspaceStore).toContain("t('dialogs.workspace.saveFailed')")
    expect(workspaceStore).not.toContain('工作区版本冲突')
    expect(workspaceStore).not.toContain('工作区同步失败')
  })

  it('keeps every reused key available in all supported locale tables', () => {
    const keys = [
      'settings.llm.profileTitle',
      'settings.llm.addProfile',
      'settings.llm.chooseProfilePreset',
      'workspaceDrawer.capabilities.profileModel',
      'shell.retry',
      'shell.workspaceSave.conflict',
      'shell.workspaceSave.failed',
      'dialogs.workspace.saveFailed',
    ]
    for (const key of keys) {
      expect(localeTables['zh-CN'][key]).toBeTruthy()
      expect(localeTables['en-US'][key]).toBeTruthy()
      expect(localeTables['ja-JP'][key]).toBeTruthy()
    }
  })
})
