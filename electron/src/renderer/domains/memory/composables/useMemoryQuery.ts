import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { MemoryRecallFeedback } from '@/api/clients/memory-client'
import { t } from '@/i18n'
import { describeFailure } from '@/shared/errors/describe-error'
import type { MemoryQueryForm, MemoryScope } from '../components/memory-panel-types'
import type { MemoryDoc, useMemoryDomain } from './useMemoryDomain'

interface MemoryQueryOptions {
  domain: Pick<ReturnType<typeof useMemoryDomain>, 'queryMemory' | 'queryRequest' | 'queryResult' | 'recordRecallFeedback'>
  initialScope: MemoryScope
  getWorkspaceId: () => string
  getActiveSession: () => { id: string } | null | undefined
}

export function useMemoryQuery({
  domain: { queryMemory, queryRequest, queryResult, recordRecallFeedback },
  initialScope,
  getWorkspaceId,
  getActiveSession,
}: MemoryQueryOptions) {
  const selectedQueryLayers = ref<string[]>([])
  const queryForm = reactive<MemoryQueryForm>({
    query: '', scope: initialScope, top_k: 5, expand_relations: true, relation_limit: 20, relation_depth: 1,
  })
  const feedbackPendingIds = ref(new Set<string>())
  const feedbackById = ref<Record<string, string>>({})
  const feedbackErrors = ref<Record<string, string>>({})

  const resetFeedback = () => {
    feedbackById.value = {}
    feedbackErrors.value = {}
  }
  const resetQueryScope = (scope: MemoryScope) => {
    resetFeedback()
    queryForm.scope = scope
  }

  const queryTrace = computed(() => queryResult.value?.trace ?? null)
  const queryHitIds = computed(() => new Set([
    ...(queryTrace.value?.selected_ids ?? []),
    ...((queryResult.value?.results ?? []).map(item => item.id).filter(Boolean)),
  ]))
  const isQueryHit = (doc: MemoryDoc) => queryHitIds.value.has(doc.id)

  const querySummary = computed(() => {
    const results = queryResult.value?.results ?? []
    if (!results.length) return ''
    const best = Math.max(...results.map(item => Number(item.score ?? 0)))
    return t('memoryPanel.querySummary', { count: results.length, score: best.toFixed(4) })
  })

  const defaultQueryLayers = ['profile', 'working', 'episodic', 'relationship', 'reflective', 'semantic']
  const effectiveQueryLayers = computed(() => {
    if (selectedQueryLayers.value.length) return selectedQueryLayers.value
    return defaultQueryLayers
  })

  const filterReasonText = computed(() => {
    const reasons = queryTrace.value?.filter_reasons ?? {}
    return Object.entries(reasons)
      .filter(([, count]) => count > 0)
      .map(([reason, count]) => `${reason} ${count}`)
      .join(' · ')
  })
  const formatLatency = (value?: number | null) => Number.isFinite(Number(value)) ? `${Number(value).toFixed(1)} ms` : '-'

  const toggleQueryLayer = (layer: string) => {
    const set = new Set(effectiveQueryLayers.value)
    if (set.has(layer)) {
      if (set.size === 1) return
      set.delete(layer)
    } else {
      set.add(layer)
    }
    selectedQueryLayers.value = [...set]
  }

  const resetQueryLayers = () => {
    selectedQueryLayers.value = []
  }

  const submitQuery = async () => {
    if (!queryForm.query.trim() || queryRequest.loading) return
    const session = getActiveSession()
    if (queryForm.scope === 'session' && !session) {
      ElMessage.warning(t('memoryPanel.sessionRequired'))
      return
    }
    resetFeedback()
    await queryMemory({
      query: queryForm.query.trim(),
      workspace_id: queryForm.scope === 'global' ? undefined : getWorkspaceId(),
      top_k: queryForm.top_k,
      session_id: queryForm.scope === 'session' ? session?.id : undefined,
      scope: queryForm.scope,
      layers: selectedQueryLayers.value.length ? effectiveQueryLayers.value : undefined,
      expand_relations: queryForm.expand_relations,
      relation_limit: queryForm.relation_limit,
      relation_depth: queryForm.relation_depth,
    })
  }

  const handleRecallFeedback = async (payload: { id: string; feedback: MemoryRecallFeedback }) => {
    if (feedbackPendingIds.value.has(payload.id)) return
    const query = queryResult.value
    if (!query?.results.some(item => item.id === payload.id)) return
    feedbackPendingIds.value = new Set([...feedbackPendingIds.value, payload.id])
    delete feedbackErrors.value[payload.id]
    try {
      const doc = query.results.find(item => item.id === payload.id)
      const sessionId = typeof doc?.metadata?.session_id === 'string' ? doc.metadata.session_id : query.trace?.session_id
      await recordRecallFeedback(payload.id, payload.feedback, sessionId)
      if (queryResult.value === query) {
        feedbackById.value[payload.id] = payload.feedback
        ElMessage.success(payload.feedback === 'helpful' ? t('memoryPanel.feedbackHelpful') : t('memoryPanel.feedbackRecorded'))
      }
    } catch (error) {
      if (queryResult.value === query) feedbackErrors.value[payload.id] = describeFailure(error, t('memoryPanel.feedbackFailed'))
    } finally {
      const next = new Set(feedbackPendingIds.value)
      next.delete(payload.id)
      feedbackPendingIds.value = next
    }
  }

  watch(() => queryForm.scope, () => {
    queryRequest.reset()
    queryResult.value = null
    resetFeedback()
  }, { flush: 'sync' })

  const queryBindings = computed(() => ({
    queryForm,
    queryLoading: queryRequest.loading,
    queryError: queryRequest.error,
    queryResult: queryResult.value,
    querySummary: querySummary.value,
    effectiveQueryLayers: effectiveQueryLayers.value,
    filterReasonText: filterReasonText.value,
    feedbackById: feedbackById.value,
    feedbackPendingIds: feedbackPendingIds.value,
    feedbackErrors: feedbackErrors.value,
    formatLatency,
    onQuery: submitQuery,
    onToggleQueryLayer: toggleQueryLayer,
    onResetQueryLayers: resetQueryLayers,
    onFeedback: handleRecallFeedback,
    onUpdateQuery: (patch: Partial<MemoryQueryForm>) => Object.assign(queryForm, patch),
  }))

  return { queryForm, queryBindings, isQueryHit, resetQueryScope }
}
