import { readFileSync } from 'node:fs'
import { computed, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { localeTables, syncLocaleFromSettings, t, type Locale } from './fullCatalog'
import { panelDeclarations } from '../domains/tools/tests/panel-script.mjs'
import { useStreamExecution } from '../domains/tools/composables/useStreamExecution'
import { useToolPanelRequests } from '../domains/tools/composables/useToolPanelRequests'

const locales = ['zh-CN', 'en-US', 'ja-JP'] as const
const { streamAction } = vi.hoisted(() => ({ streamAction: vi.fn() }))
vi.mock('@/api/client', () => ({ systemClient: { streamAction } }))
const initialLocale = 'en-US'
afterEach(() => {
  syncLocaleFromSettings(initialLocale)
  streamAction.mockReset()
})

const declarations = (url: URL, names: string[], env: Record<string, unknown>) =>
  new Function(...Object.keys(env), `${panelDeclarations(url, names)}; return { ${names.join(', ')} }`)(...Object.values(env))

describe('prompt and tool panel runtime locale regression', () => {
  it('reacts to locale changes in tool list labels and persona tabs', () => {
    const { listLabels } = useToolPanelRequests()
    const { views } = declarations(new URL('../domains/prompt/views/PromptPanel.vue', import.meta.url), ['views'], { computed, t })
    const { fields } = declarations(new URL('../domains/prompt/components/SessionPersonaOverrides.vue', import.meta.url), ['fields'], { computed, t })
    for (const locale of locales) {
      syncLocaleFromSettings(locale)
      expect(listLabels.value.skills).toBe(t('tools.recovery.list.skills'))
      expect(views.value[0].label).toBe(t('promptPanel.persona.character'))
      expect(fields.value[0].label).toBe(t('promptPanel.persona.overrideScenario'))
    }
    expect(listLabels.value.skills).toBe('スキル一覧')
    expect(views.value[0].label).toBe('キャラクター')
    expect(fields.value[0].label).toBe('このセッションの状況を上書き')
  })

  it.each(locales)('preserves request identity and interpolates recovery messages in %s', async (locale: Locale) => {
    syncLocaleFromSettings(locale)
    const requestId = 'original-request-42'
    const pendingExecution = { requestId, action: 'obs.set_scene', params: {} }
    const state = {
      actionResult: ref(''), snapshot: ref(null), execution: ref(null), pending: ref(pendingExecution),
      uncertainRequest: ref(requestId), uncertainAction: ref(null), resolving: ref(false), querying: ref(false),
      loading: ref(false), actionsLoaded: ref(true), takeoverEnabled: ref(false), previewing: ref(''),
    }
    const listFailed = vi.fn()
    streamAction.mockResolvedValue({ ok: true, requestId, terminal: false, found: true, reason: 'in_flight' })
    const { reconcileStreamExecution } = useStreamExecution({
      state,
      pageGeneration: () => 0, pageIsActive: () => true, canUseHostHttp: () => true,
      listSucceeded: vi.fn(), listFailed,
      loadStream: vi.fn(), loadStreamActions: vi.fn(), loadStreamDrafts: vi.fn(),
      loadStreamEvents: vi.fn(), loadStreamDraftConsumer: vi.fn(),
      translate: t, streamActionLabel: (action) => action, streamRiskLabel: (risk) => risk || '',
      confirm: vi.fn(), notify: { warning: vi.fn(), success: vi.fn(), error: vi.fn() },
    })
    await reconcileStreamExecution()
    expect(streamAction).toHaveBeenCalledExactlyOnceWith(requestId)
    expect(state.uncertainRequest.value).toBe(requestId)
    expect(state.pending.value).toEqual(pendingExecution)
    expect(state.actionResult.value).toBe(t('tools.recovery.originalPending', {
      requestId, status: t('tools.recovery.inFlight'),
    }))
    expect(state.actionResult.value).toContain(requestId)
    expect(state.actionResult.value).not.toMatch(/\{(?:requestId|status)\}/)
    expect(listFailed).not.toHaveBeenCalled()
    expect(state.querying.value).toBe(false)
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
