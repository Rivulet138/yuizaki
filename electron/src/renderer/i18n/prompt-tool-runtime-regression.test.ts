import { readFileSync } from 'node:fs'
import { computed, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { localeTables, syncLocaleFromSettings, t, type Locale } from './index'
import { panelDeclarations } from '../domains/tools/tests/panel-script.mjs'

const locales = ['zh-CN', 'en-US', 'ja-JP'] as const
const toolPanel = new URL('../domains/tools/views/ToolPanel.vue', import.meta.url)
const initialLocale = 'en-US'
afterEach(() => { syncLocaleFromSettings(initialLocale) })

const declarations = (url: URL, names: string[], env: Record<string, unknown>) =>
  new Function(...Object.keys(env), `${panelDeclarations(url, names)}; return { ${names.join(', ')} }`)(...Object.values(env))

describe('prompt and tool panel runtime locale regression', () => {
  it('reacts to locale changes in tool list labels and persona tabs', () => {
    const { listLabels } = declarations(toolPanel, ['listLabels'], { computed, t })
    const { views } = declarations(new URL('../domains/prompt/views/PromptPanel.vue', import.meta.url), ['views'], { computed, t })
    const { fields } = declarations(new URL('../domains/prompt/components/SessionPersonaOverrides.vue', import.meta.url), ['fields'], { computed, t })
    for (const locale of locales) {
      syncLocaleFromSettings(locale)
      expect(listLabels.value.plugins).toBe(t('tools.recovery.list.plugins'))
      expect(views.value[0].label).toBe(t('promptPanel.persona.character'))
      expect(fields.value[0].label).toBe(t('promptPanel.persona.overrideScenario'))
    }
    expect(listLabels.value.plugins).toBe('プラグイン')
    expect(views.value[0].label).toBe('キャラクター')
    expect(fields.value[0].label).toBe('このセッションの状況を上書き')
  })

  it.each(locales)('preserves request identity and interpolates recovery messages in %s', async (locale: Locale) => {
    syncLocaleFromSettings(locale)
    const requestId = 'original-request-42'
    const env = {
      pageGeneration: 0, uncertainStreamRequest: ref(requestId), queryingStreamAction: ref(false),
      uncertainStreamAction: ref(null), streamExecution: ref(null), streamPendingExecution: ref({ requestId }),
      actionResult: ref(''), listSucceeded: vi.fn(), listFailed: vi.fn(), t,
      systemClient: { streamAction: vi.fn().mockResolvedValue({
        ok: true, requestId, terminal: false, found: true, reason: 'in_flight',
      }) },
    }
    const { reconcileStreamExecution } = declarations(toolPanel, ['reconcileStreamExecution'], env)
    await reconcileStreamExecution()
    expect(env.systemClient.streamAction).toHaveBeenCalledExactlyOnceWith(requestId)
    expect(env.uncertainStreamRequest.value).toBe(requestId)
    expect(env.streamPendingExecution.value).toEqual({ requestId })
    expect(env.actionResult.value).toBe(t('tools.recovery.originalPending', {
      requestId, status: t('tools.recovery.inFlight'),
    }))
    expect(env.actionResult.value).toContain(requestId)
    expect(env.actionResult.value).not.toMatch(/\{(?:requestId|status)\}/)
    expect(env.listFailed).not.toHaveBeenCalled()
    expect(env.queryingStreamAction.value).toBe(false)
  })

  it.each(locales)('interpolates manual confirmation without changing action identifiers in %s', (locale: Locale) => {
    syncLocaleFromSettings(locale)
    const result = t('tools.recovery.confirmMessage', {
      requestId: 'req-123', action: 'obs.set_scene', outcome: t('tools.recovery.expectedSuccess'),
    })
    expect(result).toContain('req-123')
    expect(result).toContain('obs.set_scene')
    expect(result).toContain(t('tools.recovery.expectedSuccess'))
    expect(result).not.toMatch(/\{(?:requestId|action|outcome)\}/)
    expect(result).not.toBe(localeTables['en-US']['tools.recovery.confirmMessage'])
  })

  it('keeps translated dialogue examples in placeholders', () => {
    const text = readFileSync(new URL('../shared/components/prompt/WorkspacePromptEditor.vue', import.meta.url), 'utf8')
    expect(text).toContain(':placeholder="t(\'promptPanel.persona.exampleHint\')"')
    expect(text).not.toMatch(/(?:=|:)\s*t\(['"]promptPanel\.persona\.exampleHint/)
  })
})
