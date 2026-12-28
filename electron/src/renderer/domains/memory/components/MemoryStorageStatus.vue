<template>
  <section class="storage-status" aria-live="polite">
    <strong>{{ t('memoryView.scope') }}: {{ scopeLabel }} · {{ scope === 'global' ? t('memoryView.separateGlobal') : workspaceId }}<template v-if="scope === 'session'"> · {{ sessionId }}</template></strong>
    <p>{{ t('settings.memory.actualBackend') }}: {{ backendLabel }}<template v-if="status?.healthy !== undefined"> · {{ t(status.healthy ? 'settings.memory.healthy' : 'settings.memory.unhealthy') }}</template></p>
    <p>{{ t('memoryView.authority') }}: {{ storageLabel }} · {{ t('memoryView.index') }}: {{ uiStatus.label }} · {{ uiStatus.availabilityLabel }}</p>
    <p>{{ t('memoryView.authorityRevision') }}: {{ metadata.authority_revision ?? t('memoryView.revisionNotReported') }} · {{ t('memoryView.indexGeneration') }}: {{ metadata.index_generation ?? t('memoryView.notActivated') }} · {{ t('memoryView.snapshotRevision') }}: {{ metadata.index_snapshot_revision ?? t('memoryView.snapshotNotReported') }}</p>
    <p v-if="metadata.pending_index_count !== undefined">{{ t('memoryView.pendingIndexing') }}: {{ metadata.pending_index_count }}</p>
    <details v-if="metadata.last_index_error || overview?.recall_policy || overview?.by_index_status || overview?.integrity?.orphan_session_ids.length || overview?.deletion_scope">
      <summary>{{ t('memoryView.inspectorDiagnostics') }}</summary>
      <p v-if="metadata.last_index_error" role="alert">{{ metadata.last_index_error }}</p>
      <p v-if="overview?.recall_policy">{{ t('memoryView.recallPolicy') }}: {{ overview.recall_policy.scope }} · {{ t('memoryView.inheritedScopes') }}: {{ overview.recall_policy.inherited_scopes.join(', ') || '∅' }}</p>
      <p v-if="overview?.by_index_status">{{ t('memoryView.scopeIndexStates') }}: <span v-for="(count, state) in overview.by_index_status" :key="state">{{ state }} {{ count }} · </span></p>
      <details v-if="overview?.integrity?.orphan_session_ids.length">
      <summary>{{ t('memoryView.orphanSessions') }} ({{ overview.integrity.orphan_session_ids.length }})</summary>
      <p>{{ overview.integrity.orphan_resolution }}</p><code>{{ overview.integrity.orphan_session_ids.join(' · ') }}</code>
      </details>
      <p v-if="overview?.deletion_scope">{{ t('memoryView.deletionEffects') }}: <span v-for="(effect, area) in overview.deletion_scope" :key="area">{{ area }}={{ effect }} · </span></p>
    </details>
  </section>
</template>

<script setup lang="ts">
import { t } from '@/i18n'
import { computed } from 'vue'
import type { MemoryIndexStatus } from '@/api/clients/memory-client'
import type { MemoryOverviewSnapshot } from '../composables/useMemoryDomain'
import { getMemoryIndexUiStatus } from '../memory-index-status'
const props = defineProps<{ status: MemoryIndexStatus | null; overview: MemoryOverviewSnapshot | null; scope: string; workspaceId: string; sessionId?: string }>()
const metadata = computed(() => props.status?.metadata ?? props.overview?.index_health?.metadata ?? {})
const uiStatus = computed(() => getMemoryIndexUiStatus(props.status, false))
const scopeLabel = computed(() => ({
  global: t('memoryView.scopeAllWorkspaces'),
  workspace: t('memoryView.scopeWorkspace'),
  session: t('memoryView.scopeSession'),
}[props.scope] ?? t('memoryView.scopeUnknown')))
const backendLabel = computed(() => props.status?.backend === 'sqlite'
  ? t('memoryView.storageLocal')
  : props.status?.backend === 'qdrant'
    ? t('memoryView.storageVectorDatabase')
    : t('memoryView.storageUnknown'))
const storageLabel = computed(() => metadata.value.authority === 'sqlite'
  ? t('memoryView.storageLocal')
  : metadata.value.authority === 'qdrant'
    ? t('memoryView.storageVectorDatabase')
    : t('memoryView.storageUnknown'))
</script>

<style scoped>
.storage-status { padding: 12px 14px; border: 1px solid var(--yui-border); border-radius: 12px; color: var(--yui-muted); font-size: 12px; overflow-wrap: anywhere; }
.storage-status strong { color: var(--yui-text); }
.storage-status p { margin: 6px 0 0; }
.storage-status details { margin-top: 8px; }
</style>
