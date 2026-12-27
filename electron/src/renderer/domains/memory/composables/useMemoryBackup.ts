import { ref, type Ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { memoryClient } from '@/api/clients/memory-client'
import type { MemoryDocListOptions, MemoryImportResult } from '@/api/clients/memory-client'
import { t } from '@/i18n'
import { describeFailure } from '@/shared/errors/describe-error'

interface MemoryBackupOptions {
  scopedDocOptions: () => MemoryDocListOptions & { scope: string }
  memoryContextKey: () => string
  isDisposed: () => boolean
  docs: Readonly<Ref<readonly { id: string }[]>>
  scopeLabel: (scope: string) => string
  invalidateReads: () => void
  refreshMemoryState: () => Promise<void>
}

export function useMemoryBackup({
  scopedDocOptions,
  memoryContextKey,
  isDisposed,
  docs,
  scopeLabel,
  invalidateReads,
  refreshMemoryState,
}: MemoryBackupOptions) {
  const exportLoading = ref(false)
  const importLoading = ref(false)
  const importReport = ref<MemoryImportResult | null>(null)
  const importTargetLabel = ref('')
  const exportReport = ref('')
  const memoryImportInput = ref<HTMLInputElement | null>(null)

  const exportMemory = async () => {
    if (exportLoading.value) return
    exportLoading.value = true
    const options = scopedDocOptions()
    try {
      const payload = await memoryClient.exportDocs({ ...options, includeState: 'all' })
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `yuizaki-memory-${options.scope}-${encodeURIComponent(options.sessionId || options.workspaceId || 'global')}-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      URL.revokeObjectURL(url)
      exportReport.value = t('memoryPanel.exportSuccess', { count: payload.count }) + ' · ' + [payload.scope, payload.workspace_id, payload.session_id].filter(Boolean).join(' / ')
      ElMessage.success(exportReport.value)
    } catch (error) {
      ElMessage.error(describeFailure(error, t('memoryPanel.exportFailed')))
    } finally {
      exportLoading.value = false
    }
  }

  const handleMemoryImportFile = async (event: Event) => {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file || importLoading.value) return
    const options = scopedDocOptions()
    const context = memoryContextKey()
    importLoading.value = true
    importReport.value = null
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error(t('memoryPanel.importTooLarge'))
      const parsed: unknown = JSON.parse(await file.text())
      if (!parsed || typeof parsed !== 'object') throw new Error(t('memoryPanel.importInvalidJson'))
      const envelope = parsed as { format?: unknown; version?: unknown; docs?: unknown }
      if (envelope.format !== 'yuizaki-memory-export' || envelope.version !== 1 || !Array.isArray(envelope.docs)) {
        throw new Error(t('memoryPanel.importUnsupportedFormat'))
      }
      const importDocs = envelope.docs.filter((item): item is { id?: string; text: string; metadata?: Record<string, unknown> } => {
        if (!item || typeof item !== 'object') return false
        const candidate = item as { id?: unknown; text?: unknown; metadata?: unknown }
        return typeof candidate.text === 'string' && candidate.text.trim().length > 0
          && (candidate.id === undefined || typeof candidate.id === 'string')
          && (candidate.metadata === undefined || (candidate.metadata !== null && typeof candidate.metadata === 'object' && !Array.isArray(candidate.metadata)))
      })
      if (importDocs.length !== envelope.docs.length) throw new Error(t('memoryPanel.invalidBackup'))
      if (!importDocs.length) throw new Error(t('memoryPanel.importEmpty'))
      if (context !== memoryContextKey() || isDisposed()) return
      const targetLabel = [options.scope, options.workspaceId, options.sessionId].filter(Boolean).join(' / ')
      const existingIds = new Set(docs.value.map(doc => doc.id))
      const duplicateCount = importDocs.filter(doc => doc.id && existingIds.has(doc.id)).length
      await ElMessageBox.confirm(
        t('memoryPanel.importConfirmMessage', {
          count: importDocs.length,
          scope: scopeLabel(options.scope) + ' · ' + targetLabel,
          note: (duplicateCount ? t('memoryPanel.importConfirmNote', { count: duplicateCount }) + ' · ' : '') + t('memoryPanel.importScopeRemap'),
        }),
        t('memoryPanel.importConfirmTitle'),
        { confirmButtonText: t('memoryPanel.importStart'), cancelButtonText: t('memoryPanel.cancel'), type: 'info' },
      )
      if (context !== memoryContextKey() || isDisposed()) return
      invalidateReads()
      const result = await memoryClient.importDocs({
        format: 'yuizaki-memory-export',
        version: 1,
        docs: importDocs.map(doc => ({ id: doc.id, text: doc.text, metadata: doc.metadata })),
        scope: options.scope,
        workspace_id: options.scope === 'global' ? undefined : options.workspaceId,
        session_id: options.sessionId,
        conflict: 'skip',
      })
      if (context === memoryContextKey() && !isDisposed()) {
        importReport.value = result
        importTargetLabel.value = targetLabel
      }
      ElMessage.success(t('memoryPanel.importSuccess', { imported: result.imported_count, skipped: result.skipped_count }))
      await refreshMemoryState()
    } catch (error) {
      if (error !== 'cancel' && error !== 'close' && !(error instanceof Error && error.message === 'cancel')) {
        ElMessage.error(describeFailure(error, t('memoryPanel.importFailed')))
      }
    } finally {
      input.value = ''
      importLoading.value = false
    }
  }

  const importReasonLabel = (reason: string) => ({
    id_exists: t('memoryPanel.importReasonIdExists'),
    terminal_or_review_candidate: t('memoryPanel.importReasonTerminal'),
    write_failed: t('memoryPanel.importReasonWriteFailed'),
    restore_state_failed: t('memoryPanel.importReasonRestoreFailed'),
  }[reason] || reason)

  return {
    memoryImportInput,
    exportLoading,
    importLoading,
    importReport,
    importTargetLabel,
    exportReport,
    exportMemory,
    handleMemoryImportFile,
    importReasonLabel,
  }
}
