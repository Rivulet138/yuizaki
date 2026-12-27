import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { systemClient } from '@/api/client'
import { memoryClient } from '@/api/clients/memory-client'
import { petControl } from '@/utils/petControl'
import {
  createRedactedDiagnosticBundle,
  serializeRedactedDiagnosticBundle,
} from '@/app/runtime/companionDiagnosticExport'
import { createRuntimeDiagnosticReport } from '@/app/runtime/runtimeDiagnosticReport'
import { t } from '@/i18n'
import { describeFailure } from '@/shared/errors/describe-error'
import type { useSystemDomain } from './useSystemDomain'

export function useInfrastructureDiagnostics({ diagnostics, diagnosticsRequest }: Pick<ReturnType<typeof useSystemDomain>, 'diagnostics' | 'diagnosticsRequest'>) {
  const runtimeExceptions = computed(() => diagnostics.value?.runtimeExceptions ?? [])

  const envChecks = computed(() => {
    const env = diagnostics.value?.envCheck
    if (!env) return []
    return [
      { label: t('infrastructure.pythonApp'), value: 'python/app.py', ok: env.pythonAppExists },
      { label: t('infrastructure.pythonVenv'), value: env.pythonVenvPath, ok: env.pythonVenvExists },
      { label: t('infrastructure.rendererDist'), value: 'dist/renderer/index.html', ok: env.rendererDistExists },
      { label: t('infrastructure.pluginDir'), value: 'electron/plugins', ok: env.pluginDirExists },
      { label: t('infrastructure.backupDir'), value: '../backups', ok: env.backupDirExists },
    ]
  })

  const envPassedCount = computed(() => envChecks.value.filter((item) => item.ok).length)
  const envStatusLabel = computed(() => {
    if (diagnosticsRequest.loading) return t('infrastructure.diagnosticRefreshing')
    if (diagnosticsRequest.error) return t('infrastructure.diagnosticFailed')
    if (!diagnostics.value) return t('infrastructure.waitingSnapshot')
    return t('infrastructure.itemsPassed', { passed: envPassedCount.value, total: envChecks.value.length })
  })

  const isElectronPanel = computed(() => Boolean(window.petApi?.window))

  const serviceCards = computed(() => {
    const snapshot = diagnostics.value
    if (!snapshot) return []
    return [
      {
        label: t('infrastructure.controlService'),
        detail: snapshot.status === 'ok' ? t('infrastructure.controlResponded') : t('infrastructure.statusValue', { status: snapshot.status }),
        ok: snapshot.status === 'ok',
        tone: 'emerald',
      },
      {
        label: t('infrastructure.petWindow'),
        detail: isElectronPanel.value
          ? (snapshot.petWindowVisible ? t('infrastructure.petWindowVisible') : t('infrastructure.petWindowHidden'))
          : t('infrastructure.browserNoPetWindow'),
        ok: !isElectronPanel.value || snapshot.petWindowVisible,
        tone: 'blue',
      },
      {
        label: t('infrastructure.live2dOverlay'),
        detail: snapshot.petOverlayVisible ? t('infrastructure.overlayVisible') : t('infrastructure.overlayHidden'),
        ok: snapshot.petOverlayVisible,
        tone: 'violet',
      },
      {
        label: t('infrastructure.pluginRuntime'),
        detail: t('infrastructure.pluginSummary', { count: snapshot.pluginCount, active: snapshot.activePluginExecutions }),
        ok: snapshot.pluginErrorCount === 0,
        tone: snapshot.pluginErrorCount === 0 ? 'emerald' : 'rose',
      },
    ]
  })

  const overallHealthy = computed(() => {
    const snapshot = diagnostics.value
    return Boolean(
      snapshot &&
      snapshot.status === 'ok' &&
      snapshot.pluginErrorCount === 0 &&
      runtimeExceptions.value.length === 0 &&
      (snapshot.petWindowVisible || !isElectronPanel.value)
    )
  })

  const serviceStatusLabel = computed(() => {
    if (diagnosticsRequest.loading) return t('infrastructure.checking')
    if (diagnosticsRequest.error) return t('infrastructure.diagnosticFailed')
    if (!diagnostics.value) return t('infrastructure.waitingDiagnostics')
    return overallHealthy.value ? t('infrastructure.allAvailable') : t('infrastructure.needsAttention')
  })

  const serviceStatusTagType = computed(() => {
    if (!diagnostics.value || diagnosticsRequest.loading) return 'info'
    return overallHealthy.value ? 'success' : 'danger'
  })

  const exceptionStatusLabel = computed(() => {
    if (diagnosticsRequest.loading) return t('infrastructure.diagnosticRefreshing')
    if (diagnosticsRequest.error) return t('infrastructure.diagnosticFailed')
    if (!diagnostics.value) return t('infrastructure.waitingSnapshot')
    return t('infrastructure.exceptionCount', { count: runtimeExceptions.value.length })
  })

  const exceptionTagLabel = computed(() => {
    if (diagnosticsRequest.loading) return t('infrastructure.checking')
    if (diagnosticsRequest.error) return t('infrastructure.diagnosticFailed')
    if (!diagnostics.value) return t('infrastructure.waitingDiagnostics')
    return runtimeExceptions.value.length ? t('infrastructure.hasException') : t('infrastructure.clean')
  })

  const exceptionTagType = computed(() => {
    if (!diagnostics.value || diagnosticsRequest.loading) return 'info'
    return runtimeExceptions.value.length ? 'danger' : 'success'
  })

  const runtimeDiagnosticExporting = ref(false)

  const downloadRuntimeDiagnostic = async () => {
    if (runtimeDiagnosticExporting.value) return
    runtimeDiagnosticExporting.value = true
    try {
      const sources = await Promise.allSettled([
        Promise.resolve(diagnostics.value ?? systemClient.diagnostics()),
        systemClient.experienceMetrics(),
        systemClient.voiceDiagnostics(),
        systemClient.providers(),
        systemClient.connectors(),
        systemClient.platforms(),
        memoryClient.getIndexStatus(),
        petControl.getAvatarCapabilities(),
        systemClient.companionRuntime(),
      ])
      const values = sources.map((source) => source.status === 'fulfilled' ? source.value : null)
      const successfulSources = sources.filter((source) => source.status === 'fulfilled').length
      const voiceSnapshot = values[2] as Record<string, unknown> | null
      const voiceCapability = voiceSnapshot?.capability as Record<string, unknown> | undefined
      const avatarResponse = values[7] as { capabilities?: Record<string, unknown> } | null
      const avatarCapabilities = avatarResponse?.capabilities
      const report = createRuntimeDiagnosticReport({
        runtime: (() => {
          const snapshot = values[0] as Record<string, unknown> | null
          return snapshot ? {
            status: snapshot.status,
            petWindowVisible: snapshot.petWindowVisible,
            petOverlayVisible: snapshot.petOverlayVisible,
            pluginCount: snapshot.pluginCount,
            pluginErrorCount: snapshot.pluginErrorCount,
            activePluginExecutions: snapshot.activePluginExecutions,
            runtimeExceptionCount: Array.isArray(snapshot.runtimeExceptions) ? snapshot.runtimeExceptions.length : 0,
          } : null
        })(),
        experience: values[1],
        voice: voiceSnapshot ? {
          sampleCount: voiceSnapshot.sample_count,
          evidenceKindCount: Array.isArray(voiceSnapshot.evidence_kinds) ? voiceSnapshot.evidence_kinds.length : 0,
          evidenceClaimAvailable: typeof voiceSnapshot.evidence_claim === 'string' && voiceSnapshot.evidence_claim.length > 0,
          capabilityState: voiceCapability?.voice,
          textChatState: voiceCapability?.text_chat,
          textChatBlockedByVoice: voiceCapability?.text_chat_blocked_by_voice,
        } : null,
        providers: values[3],
        connectors: values[4],
        platforms: values[5],
        memory: values[6],
        avatar: avatarCapabilities ? {
          expressionCount: Array.isArray(avatarCapabilities.expressions) ? avatarCapabilities.expressions.length : 0,
          motionCount: Array.isArray(avatarCapabilities.motions) ? avatarCapabilities.motions.length : 0,
          parameterCount: Array.isArray(avatarCapabilities.parameters) ? avatarCapabilities.parameters.length : 0,
          actions: avatarCapabilities.actions,
        } : null,
        companion: values[8],
        collection: {
          requestedSourceCount: sources.length,
          successfulSourceCount: successfulSources,
          failedSourceCount: sources.length - successfulSources,
        },
      })
      const redacted = createRedactedDiagnosticBundle({ data: report.report })
      const serialized = serializeRedactedDiagnosticBundle(redacted)
      if (!serialized.ok) throw new Error(t('infrastructure.reportSanitizeFailed'))
      const url = URL.createObjectURL(new Blob([serialized.json], { type: 'application/json' }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `yuizaki-runtime-diagnostic-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      ElMessage.success(t('infrastructure.exportedDiagnostic', { ok: successfulSources, total: sources.length }))
    } catch (error) {
      ElMessage.error(describeFailure(error, t('infrastructure.exportFailed')))
    } finally {
      runtimeDiagnosticExporting.value = false
    }
  }

  return {
    runtimeExceptions,
    envChecks,
    envStatusLabel,
    serviceCards,
    serviceStatusLabel,
    serviceStatusTagType,
    exceptionStatusLabel,
    exceptionTagLabel,
    exceptionTagType,
    runtimeDiagnosticExporting,
    downloadRuntimeDiagnostic,
  }
}
