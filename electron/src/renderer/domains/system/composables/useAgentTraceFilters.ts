import { computed, ref, type Ref } from 'vue'
import { t } from '@/i18n'
import { groupSearchText, normalizeStatus, traceGroupCount, type StatusFilter, type TraceFilter, type TraceGroup } from '../agentTraceProjection'

export function useAgentTraceFilters(traceGroups: Ref<TraceGroup[]>) {
  const traceSearch = ref('')
  const traceFilter = ref<TraceFilter>('all')
  const statusFilter = ref<StatusFilter>('all')
  const selectedTraceId = ref('')

  const filteredTraceGroups = computed(() => {
    const query = traceSearch.value.trim().toLowerCase()
    return traceGroups.value.filter((group) => {
      if (traceFilter.value !== 'all' && traceGroupCount(group, traceFilter.value) <= 0) return false
      if (statusFilter.value !== 'all' && normalizeStatus(group.status) !== statusFilter.value) return false
      if (!query) return true
      return groupSearchText(group).includes(query)
    })
  })

  const selectedTrace = computed(() => {
    const selected = filteredTraceGroups.value.find(group => group.requestId === selectedTraceId.value)
    return selected ?? filteredTraceGroups.value[0] ?? null
  })

  const activeTraceFilterLabel = computed(() => {
    const typeLabel: Record<TraceFilter, string> = {
      all: t('trace.filterSummary.all'), planner: t('trace.filterSummary.planner'), steps: t('trace.filterSummary.steps'),
      scheduler: t('trace.filterSummary.scheduler'), runtime_loop: t('trace.filterSummary.runtimeLoop'),
    }
    const statusLabelText: Record<StatusFilter, string> = {
      all: t('trace.filter.statusAll'), ok: t('trace.filter.statusOk'), error: t('trace.status.failed'), partial: t('trace.filter.statusPartial'),
    }
    const search = traceSearch.value.trim()
    return `${typeLabel[traceFilter.value]} · ${statusLabelText[statusFilter.value]}${search ? ` · ${t('trace.filterSummary.search', { query: search })}` : ''}`
  })

  return { traceSearch, traceFilter, statusFilter, selectedTraceId, filteredTraceGroups, selectedTrace, activeTraceFilterLabel }
}
