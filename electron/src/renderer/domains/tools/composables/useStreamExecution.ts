import type { Ref } from 'vue'
import { systemClient } from '@/api/client'
import type {
  StreamActionLookup,
  StreamExecuteResponse,
  StreamReplyDraft,
  StreamRuntimeSnapshot,
} from '../../../../shared/capability'
import { describeFailure } from '@/shared/errors/describe-error'

interface PendingStreamExecution {
  requestId: string
  action: string
  params: Record<string, unknown>
}

interface StreamExecutionState {
  actionResult: Ref<string>
  snapshot: Ref<StreamRuntimeSnapshot | null>
  execution: Ref<StreamExecuteResponse | null>
  pending: Ref<PendingStreamExecution | null>
  uncertainRequest: Ref<string>
  uncertainAction: Ref<StreamActionLookup | null>
  resolving: Ref<boolean>
  querying: Ref<boolean>
  loading: Ref<boolean>
  actionsLoaded: Ref<boolean>
  takeoverEnabled: Ref<boolean>
  previewing: Ref<string>
}

interface StreamExecutionDependencies {
  state: StreamExecutionState
  pageGeneration: () => number
  pageIsActive: () => boolean
  canUseHostHttp: () => boolean
  listSucceeded: (source: string) => void
  listFailed: (source: string, error: unknown) => void
  loadStream: () => Promise<void>
  loadStreamActions: () => Promise<void>
  loadStreamDrafts: () => Promise<void>
  loadStreamEvents: () => Promise<void>
  loadStreamDraftConsumer: () => Promise<void>
  translate: (key: string, params?: Record<string, unknown>) => string
  streamActionLabel: (action: string) => string
  streamRiskLabel: (risk: string | undefined) => string
  confirm: (message: string, title: string, confirmButtonText: string) => Promise<void>
  notify: {
    warning: (message: string) => void
    success: (message: string) => void
    error: (message: string) => void
  }
}

export function useStreamExecution(deps: StreamExecutionDependencies) {
  const state = deps.state
  const t = deps.translate

  async function previewStream(kind: string, params: Record<string, unknown> = {}, loadingKey = kind) {
    if (state.loading.value || state.previewing.value || state.uncertainRequest.value) return
    state.previewing.value = loadingKey
    state.pending.value = null
    const generation = deps.pageGeneration()
    try {
      const result = await systemClient.previewStream(kind, params)
      if (generation !== deps.pageGeneration() || !deps.pageIsActive()) return
      if (result.ok && result.preview?.requestId) {
        state.snapshot.value = { ...(state.snapshot.value || { state: 'disconnected' }), state: 'preview', preview: result.preview }
        state.execution.value = null
        state.pending.value = {
          requestId: String(result.preview.requestId || ''),
          action: String(result.preview.action || result.preview.kind || kind),
          params: JSON.parse(JSON.stringify(result.preview.params || {})),
        }
      }
      if (!result.ok) deps.notify.warning(result.error || t('tools.stream.previewUnavailable'))
      else deps.notify.success(t('tools.stream.previewReady'))
    } catch (error) {
      const message = describeFailure(error, t('tools.log.unknownError'))
      deps.notify.error(t('tools.stream.previewError', { message }))
    } finally {
      state.previewing.value = ''
    }
  }

  async function previewDraftSend(draft: StreamReplyDraft) {
    if (!draft.reply || draft.sent || ['known_success', 'unknown_effect', 'sending'].includes(draft.sendStatus || '')) return
    await previewStream('stream.chat_send', { text: draft.reply, draftId: draft.draftId }, `stream.chat_send:${draft.draftId}`)
  }

  async function reconcileStreamExecution() {
    const generation = deps.pageGeneration()
    const requestId = state.uncertainRequest.value
    if (!requestId || state.querying.value) return
    state.querying.value = true
    try {
      const snapshot = await systemClient.streamAction(requestId)
      if (generation !== deps.pageGeneration() || requestId !== state.uncertainRequest.value) return
      if (!snapshot.ok || snapshot.requestId !== requestId || typeof snapshot.terminal !== 'boolean') throw new Error(t('tools.recovery.missingStatus'))
      state.uncertainAction.value = snapshot
      if (snapshot.terminal && snapshot.status === 'known_success') {
        state.execution.value = { ok: true, requestId, outcome: 'known_success', verificationStatus: snapshot.action?.verificationStatus }
        state.uncertainRequest.value = ''
        state.pending.value = null
        state.actionResult.value = t('tools.recovery.originalSucceeded', { requestId })
      } else if (snapshot.terminal && snapshot.status === 'failed') {
        state.uncertainRequest.value = ''
        state.pending.value = null
        state.actionResult.value = t('tools.recovery.originalFailed', { requestId })
      } else if (!snapshot.found) {
        state.actionResult.value = t('tools.recovery.originalMissing', { requestId })
      } else {
        state.actionResult.value = t('tools.recovery.originalPending', {
          requestId,
          status: snapshot.reason === 'in_flight' ? t('tools.recovery.inFlight') : t('tools.recovery.effectsUnconfirmed'),
        })
      }
      deps.listSucceeded('actions')
    } catch (error) {
      if (generation === deps.pageGeneration()) deps.listFailed('actions', error)
    } finally {
      if (generation === deps.pageGeneration()) state.querying.value = false
    }
  }

  async function takeOverStreamRecovery() {
    if (state.resolving.value) return
    state.resolving.value = true
    try {
      const result = await systemClient.setStreamTakeover(true)
      if (!result.ok) throw new Error(result.error || t('tools.recovery.takeOverFailed'))
      state.takeoverEnabled.value = true
      await Promise.allSettled([deps.loadStream(), reconcileStreamExecution()])
    } catch (error) {
      deps.listFailed('actions', error)
    } finally {
      state.resolving.value = false
    }
  }

  async function resolveUnknownStreamAction(outcome: 'known_success' | 'failed') {
    const snapshot = state.uncertainAction.value
    if (state.resolving.value || !snapshot?.action || !snapshot.recovery.canResolve || !snapshot.recovery.humanTakeover) return
    const requestId = state.uncertainRequest.value
    if (snapshot.requestId !== requestId) return
    const action = snapshot.action.action
    state.resolving.value = true
    try {
      try {
        await deps.confirm(
          t('tools.recovery.confirmMessage', {
            requestId,
            action,
            outcome: outcome === 'known_success' ? t('tools.recovery.expectedSuccess') : t('tools.recovery.expectedFailure'),
          }),
          t('tools.recovery.confirmTitle'),
          t('tools.recovery.confirmRecord'),
        )
      } catch { return }
      if (requestId !== state.uncertainRequest.value) return
      const result = await systemClient.resolveStreamAction({ request_id: requestId, action, outcome, confirmed: true })
      if (!result.ok || result.requestId !== requestId || !result.terminal || result.status !== outcome) throw new Error(t('tools.recovery.resolutionUnconfirmed'))
      await reconcileStreamExecution()
      await Promise.allSettled([deps.loadStreamActions(), deps.loadStreamDrafts()])
      if (result.draftSyncError) deps.listFailed('drafts', new Error(t('tools.recovery.draftSyncFailed', { error: result.draftSyncError })))
    } catch (error) {
      deps.listFailed('actions', error)
      await reconcileStreamExecution()
    } finally {
      state.resolving.value = false
    }
  }

  async function confirmStreamExecution() {
    if (state.loading.value || state.uncertainRequest.value) return
    if (!state.actionsLoaded.value) {
      deps.notify.warning(t('tools.recovery.loadAuditFirst'))
      return
    }
    const pending = state.pending.value
    if (!pending?.requestId || !deps.canUseHostHttp()) {
      deps.notify.warning(t('tools.stream.previewExpired'))
      return
    }
    const frozen = JSON.parse(JSON.stringify(pending)) as PendingStreamExecution
    state.loading.value = true
    try {
      try {
        await deps.confirm(
          t('tools.stream.confirmExecuteMessage', {
            action: deps.streamActionLabel(frozen.action),
            risk: deps.streamRiskLabel(state.snapshot.value?.preview?.riskLevel),
          }),
          t('tools.stream.confirmTitle'),
          t('tools.stream.confirmExecute'),
        )
      } catch { return }
      await deps.loadStreamActions()
      if (!deps.pageIsActive() || !state.actionsLoaded.value || state.uncertainRequest.value) return
      state.uncertainRequest.value = frozen.requestId
      try {
        const result = await systemClient.executeStream({ ...frozen, confirmed: true })
        if (result.requestId !== frozen.requestId) throw new Error(t('tools.recovery.requestMismatch'))
        state.execution.value = result
        if (result.state && state.snapshot.value) state.snapshot.value = { ...state.snapshot.value, state: result.state }
        const terminal = result.outcome === 'known_success' || result.outcome === 'failed' || (!result.ok && result.externalSideEffects === false)
        if (terminal && !['unknown_effect', 'sending'].includes(result.verificationStatus || '')) {
          state.uncertainRequest.value = ''
          state.pending.value = null
        }
        state.actionResult.value = state.uncertainRequest.value
          ? t('tools.recovery.requestUnknown', { requestId: frozen.requestId })
          : result.ok
            ? t('tools.stream.executionDoneWith', { status: result.verificationStatus || result.outcome || t('tools.stream.submitted') })
            : result.message || result.error || t('tools.stream.executionFailedHint')
      } catch (error) {
        state.uncertainRequest.value = frozen.requestId
        state.execution.value = {
          ok: false,
          requestId: frozen.requestId,
          outcome: 'unknown_effect',
          externalSideEffects: true,
          message: describeFailure(error, t('tools.recovery.unknownFallback')),
        }
        state.actionResult.value = t('tools.recovery.requestUnknown', { requestId: frozen.requestId })
      }
      await Promise.allSettled([deps.loadStream(), deps.loadStreamEvents(), deps.loadStreamActions(), deps.loadStreamDraftConsumer()])
      if (state.uncertainRequest.value) await reconcileStreamExecution()
    } finally {
      state.loading.value = false
    }
  }

  return {
    previewStream,
    previewDraftSend,
    reconcileStreamExecution,
    takeOverStreamRecovery,
    resolveUnknownStreamAction,
    confirmStreamExecution,
  }
}
