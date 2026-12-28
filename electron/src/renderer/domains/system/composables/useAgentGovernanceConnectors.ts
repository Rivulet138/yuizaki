import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, reactive, ref, watch } from 'vue'
import { systemClient } from '@/api/client'
import { t } from '@/i18n'
import { describeError } from '@/shared/errors/describe-error'
import type { ConnectorDeliveryLookup, ConnectorStatus, MessageConnectorConfigSnapshot, MessageConnectorConfigUpdate } from '@/../shared/agent'
import { messageConnectorIds } from '../components/connector-pane'
import type { ConnectorDraft, ConnectorPaneApi, MessageConnectorId } from '../components/connector-pane'
import { createGovernancePresentation } from '../governancePresentation'
import type { useSystemDomain } from './useSystemDomain'

export function useAgentGovernanceConnectors(
  system: ReturnType<typeof useSystemDomain>,
  isPageActive: () => boolean,
  shouldPollBridge: () => boolean,
) {
  const {
    connectors,
    disableConnectorRequest,
    connectorDeliveries,
    connectorRecovery,
    connectorAccounts,
    connectorProbes,
    loadConnectorAccount,
    loginConnectorAccount,
    refreshConnectorAccount,
    logoutConnectorAccount,
    connectorDeliveriesRequest,
    connectorProbeRequest,
    cancelConnectorEventRequest,
    resolveConnectorEventRequest,
    loadConnectors,
    loadConnectorDeliveries,
    probeConnector,
    qqBridge,
    loadQqBridge,
    installQqBridge,
    startQqBridge,
    stopQqBridge,
    setQqBridgeSignServer,
    logoutQqBridge,
    disableConnector,
  } = system
  const {
    connectorDisplayName,
    formatRecoveryTime,
    connectorDeliveryStatusLabel,
    connectorProbeStatusLabel,
    connectorProbeTagType,
  } = createGovernancePresentation(t)

  const disablingConnectorIds = ref(new Set<string>())
  const bridgeBusy = ref(false)
  const loadingConnectorConfigIds = ref(new Set<string>())
  const savingConnectorIds = ref(new Set<string>())
  const retryingDeliveryKeys = ref(new Set<string>())
  const accountBusyIds = ref(new Set<string>())
  const probingConnectorIds = ref(new Set<string>())

  const credentialNotice = ref('')
  const connectorDraftBaselines = new Map<MessageConnectorId, string>()
  const connectorDraftEpochs = new Map<MessageConnectorId, number>()
  const deliveryOperations = new Set<string>()
  const completedDeliveries = new Set<string>()
  const deliveryNotice = ref('')
  const uncertainDeliveryKey = 'yuizaki.connector.unknown-deliveries'
  const readUncertainDeliveries = (): Record<string, { eventId: string; attemptCount: number }> => {
    try {
      const value: unknown = JSON.parse(window.sessionStorage.getItem(uncertainDeliveryKey) || '{}')
      if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
      return Object.fromEntries(Object.entries(value).filter(([, item]) => item && typeof item.eventId === 'string' && Number.isFinite(item.attemptCount)))
    } catch { return {} }
  }
  const uncertainDeliveries = reactive(readUncertainDeliveries())
  const deliveryLookups = ref<Record<string, ConnectorDeliveryLookup>>({})
  const queryingDeliveryKeys = ref(new Set<string>())
  const deliveryRecoveryRows = computed(() => [...new Set([...Object.keys(uncertainDeliveries), ...Object.keys(deliveryLookups.value)])].flatMap((operationKey) => {
    const separator = operationKey.indexOf(':')
    const connectorId = operationKey.slice(0, separator) as MessageConnectorId
    if (!messageConnectorIds.includes(connectorId)) return []
    const snapshot = deliveryLookups.value[operationKey]
    return [{ operationKey, connectorId, deliveryKey: operationKey.slice(separator + 1), eventId: uncertainDeliveries[operationKey]?.eventId || snapshot?.delivery?.eventId || '', snapshot }]
  }))
  if (Object.keys(uncertainDeliveries).length) deliveryNotice.value = t('governance.deliveryUncertain')
  const persistUncertainDeliveries = () => {
    try { window.sessionStorage.setItem(uncertainDeliveryKey, JSON.stringify(uncertainDeliveries)) } catch { /* Keep the in-memory lock. */ }
  }

  const connectorConfigs = reactive<Partial<Record<MessageConnectorId, MessageConnectorConfigSnapshot>>>({})
  const newConnectorDraft = (): ConnectorDraft => ({ enabled: false, botToken: '', webhookSecret: '', publicKey: '', accountMode: 'personal_bridge', bridgeUrl: '', bridgeProtocol: 'generic', bridgeToken: '', clearBotToken: false, clearWebhookSecret: false, clearPublicKey: false, clearBridgeUrl: false, clearBridgeProtocol: false, clearBridgeToken: false })
  const connectorDrafts = reactive<Record<MessageConnectorId, ConnectorDraft>>({
    telegram: newConnectorDraft(),
    discord: newConnectorDraft(),
    qq: newConnectorDraft(),
    wechat: newConnectorDraft(),
  })

  const addPending = (setRef: { value: Set<string> }, key: string) => {
    setRef.value = new Set(setRef.value).add(key)
  }

  const removePending = (setRef: { value: Set<string> }, key: string) => {
    const next = new Set(setRef.value)
    next.delete(key)
    setRef.value = next
  }

  const connectorRows = computed<ConnectorStatus[]>(() => connectors.value?.connectors || [])
  const connectorSummary = computed(() => connectors.value?.summary || {
    total: 0,
    installed: 0,
    enabled: 0,
    running: 0,
    failures: 0,
    uninstalled: 0,
    canDisable: 0,
  })

  const connectorMutationError = computed(() => disableConnectorRequest.error)

  const copyConnectorWebhookPath = async (connectorId: MessageConnectorId) => {
    const path = connectorConfigs[connectorId]?.webhookPath
    if (!path) return
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable')
      await navigator.clipboard.writeText(path)
      ElMessage.success(t('governance.toast.webhookPathCopied'))
    } catch {
      ElMessage.warning(t('governance.toast.clipboardUnavailable'))
    }
  }

  const connectorDeliveryRows = (connectorId: MessageConnectorId) => connectorDeliveries.value[connectorId] || []
  const connectorRecoverySnapshot = (connectorId: MessageConnectorId) => connectorRecovery.value[connectorId]
  const refreshConnectorState = async (connectorId: MessageConnectorId) => {
    // Reconcile both the delivery projection and connector health after an operator action.
    await Promise.all([
      loadConnectorDeliveries(connectorId),
      loadConnectors(),
    ])
  }
  const connectorProbeSnapshot = (connectorId: MessageConnectorId) => connectorProbes.value[connectorId]
  const cancellingEventIds = ref(new Set<string>())
  const resolvingEventIds = ref(new Set<string>())

  const cancelConnectorEventItem = async (connectorId: MessageConnectorId, eventId: string) => {
    if (cancellingEventIds.value.has(eventId)) return
    addPending(cancellingEventIds, eventId)
    try {
      const result = await systemClient.cancelConnectorEvent(connectorId, eventId)
      if (result?.cancelled) ElMessage.success(t('governance.toast.eventCancelled'))
      else ElMessage.warning(cancelConnectorEventRequest.error || t('governance.toast.tooLateToCancel'))
    } catch (error) {
      ElMessage.warning(error instanceof Error ? describeError(error) : t('governance.toast.cancelStateUnknown'))
    } finally {
      removePending(cancellingEventIds, eventId)
      await refreshConnectorState(connectorId).catch(() => undefined)
    }
  }

  const lookupOriginalDelivery = async (connectorId: MessageConnectorId, deliveryKey: string, eventId?: string) => {
    const snapshot = await systemClient.connectorDelivery(connectorId, deliveryKey)
    const operationKey = `${connectorId}:${deliveryKey}`
    const expectedEventId = eventId || uncertainDeliveries[operationKey]?.eventId
    if (snapshot.delivery && expectedEventId && snapshot.delivery.eventId !== expectedEventId) throw new Error(t('governance.deliveryIdentityMismatch'))
    deliveryLookups.value[operationKey] = snapshot
    const uncertain = uncertainDeliveries[operationKey]
    if (snapshot.delivery?.status === 'delivered' || (snapshot.delivery?.status === 'failed' && uncertain && snapshot.delivery.attemptCount > uncertain.attemptCount)) {
      delete uncertainDeliveries[operationKey]
      persistUncertainDeliveries()
    }
    return snapshot
  }
  const queryUnknownDelivery = async (connectorId: MessageConnectorId, deliveryKey: string) => {
    const operationKey = `${connectorId}:${deliveryKey}`
    if (queryingDeliveryKeys.value.has(operationKey)) return
    addPending(queryingDeliveryKeys, operationKey)
    try {
      const result = await lookupOriginalDelivery(connectorId, deliveryKey)
      deliveryNotice.value = result.found
        ? t('governance.deliveryQueryResult', { key: deliveryKey, status: connectorDeliveryStatusLabel(result.status) })
        : t('governance.deliveryNotFound', { key: deliveryKey })
    } catch (error) {
      delete deliveryLookups.value[operationKey]
      deliveryNotice.value = t('governance.deliveryQueryFailed', { error: describeError(error) })
    } finally { removePending(queryingDeliveryKeys, operationKey) }
  }
  const refreshUnknownDeliveries = async () => {
    await Promise.allSettled(Object.keys(uncertainDeliveries).map((operationKey) => {
      const separator = operationKey.indexOf(':')
      const connectorId = operationKey.slice(0, separator) as MessageConnectorId
      if (messageConnectorIds.includes(connectorId)) return queryUnknownDelivery(connectorId, operationKey.slice(separator + 1))
    }))
  }

  const retryDeliveryItem = async (connectorId: MessageConnectorId, deliveryKey: string) => {
    const operationKey = `${connectorId}:${deliveryKey}`
    if (deliveryOperations.has(operationKey)) return
    deliveryOperations.add(operationKey)
    addPending(retryingDeliveryKeys, deliveryKey)
    try {
      // Read the terminal state first; never resend a completed or uncertain effect.
      const latest = await lookupOriginalDelivery(connectorId, deliveryKey)
      const delivery = latest.delivery
      if (completedDeliveries.has(operationKey) || delivery?.status === 'delivered') {
        delete uncertainDeliveries[operationKey]
        persistUncertainDeliveries()
        deliveryNotice.value = ''
        ElMessage.info(t('governance.toast.alreadySent'))
        return
      }
      const uncertain = uncertainDeliveries[operationKey]
      if (uncertain && (!delivery || delivery.eventId !== uncertain.eventId || delivery.status !== 'failed' || delivery.attemptCount <= uncertain.attemptCount)) {
        deliveryNotice.value = t('governance.deliveryUnconfirmed', { key: deliveryKey })
        ElMessage.warning(deliveryNotice.value)
        return
      }
      if (!delivery?.eventId || !delivery.idempotencyKey || delivery.status !== 'failed' || !delivery.retryable) {
        ElMessage.warning(t('governance.deliveryRetryUnavailable'))
        return
      }
      if (!isPageActive()) return
      uncertainDeliveries[operationKey] = { eventId: delivery.eventId, attemptCount: delivery.attemptCount }
      persistUncertainDeliveries()
      const result = await systemClient.retryConnectorDelivery(connectorId, delivery.deliveryKey)
      if (result.delivery && (result.delivery.deliveryKey !== deliveryKey || result.delivery.eventId !== delivery.eventId)) {
        deliveryNotice.value = t('governance.deliveryResponseMismatch')
        ElMessage.warning(deliveryNotice.value)
        return
      }
      if (result.ok) {
        if (result.alreadySent || result.delivery?.status === 'delivered') {
          completedDeliveries.add(operationKey)
          delete uncertainDeliveries[operationKey]
          persistUncertainDeliveries()
          deliveryNotice.value = ''
        }
        ElMessage.success(result.alreadySent ? t('governance.toast.alreadySent') : t('governance.deliveryRetryAccepted'))
      } else ElMessage.warning(t('governance.toast.redeliverFailed'))
    } catch (error) {
      deliveryNotice.value = t('governance.deliveryOutcomeUnknown', { error: describeError(error) })
      ElMessage.warning(deliveryNotice.value)
    } finally {
      removePending(retryingDeliveryKeys, deliveryKey)
      deliveryOperations.delete(operationKey)
      await refreshConnectorState(connectorId).catch(() => undefined)
    }
  }

  const resolveConnectorEventItem = async (
    connectorId: MessageConnectorId,
    eventId: string,
    outcome: 'delivered' | 'failed',
    deliveryKey = `connector:${connectorId}:${eventId}`,
  ) => {
    if (resolvingEventIds.value.has(eventId)) return
    addPending(resolvingEventIds, eventId)
    try {
      await ElMessageBox.confirm(
        outcome === 'delivered'
          ? t('governance.confirm.resolveDeliveredMessage')
          : t('governance.confirm.resolveFailedMessage'),
        outcome === 'delivered' ? t('governance.confirm.resolveDeliveredTitle') : t('governance.confirm.resolveFailedTitle'),
        {
          confirmButtonText: outcome === 'delivered' ? t('governance.confirm.markDelivered') : t('governance.confirm.markFailed'),
          cancelButtonText: t('governance.common.cancel'),
          type: outcome === 'delivered' ? 'info' : 'warning',
        },
      )
    } catch {
      removePending(resolvingEventIds, eventId)
      return
    }
    try {
      const latest = await lookupOriginalDelivery(connectorId, deliveryKey, eventId)
      const delivery = latest.delivery
      if (!delivery || delivery.status === 'delivered' || !delivery.resolvable) {
        ElMessage.info(delivery?.status === 'delivered' ? t('governance.toast.alreadySent') : t('governance.toast.stateNotConverged'))
        return
      }
      const result = await systemClient.resolveConnectorEvent(connectorId, eventId, outcome)
      if (result?.ok) {
        if (!result.delivery || result.delivery.deliveryKey !== deliveryKey || result.delivery.eventId !== eventId || result.delivery.connectorId !== connectorId || result.delivery.status !== outcome) throw new Error(t('governance.deliveryResolutionMismatch'))
        await lookupOriginalDelivery(connectorId, deliveryKey, eventId)
        delete uncertainDeliveries[`${connectorId}:${delivery.deliveryKey}`]
        persistUncertainDeliveries()
        deliveryNotice.value = ''
        ElMessage.success(result.alreadyResolved ? t('governance.toast.stateConverged') : outcome === 'delivered' ? t('governance.toast.markedDelivered') : t('governance.toast.markedFailed'))
      } else {
        ElMessage.warning(resolveConnectorEventRequest.error || t('governance.toast.stateNotConverged'))
      }
    } catch (error) {
      ElMessage.warning(error instanceof Error ? describeError(error) : t('governance.toast.stateNotConverged'))
    } finally {
      removePending(resolvingEventIds, eventId)
      await refreshConnectorState(connectorId).catch(() => undefined)
    }
  }

  const probeConnectorItem = async (connectorId: MessageConnectorId, notify = true) => {
    addPending(probingConnectorIds, connectorId)
    try {
      const result = await probeConnector(connectorId)
      if (!notify) return result
      if (result?.ok) ElMessage.success(connectorProbeStatusLabel(result))
      else if (result) ElMessage.warning(connectorProbeStatusLabel(result))
      else if (connectorProbeRequest.error) ElMessage.error(connectorProbeRequest.error)
      return result
    } finally {
      removePending(probingConnectorIds, connectorId)
    }
  }

  const disableConnectorItem = async (connectorId: string) => {
    const connector = connectorRows.value.find((item) => item.id === connectorId)
    if (!connector?.canDisable || connector.state === 'disabled') return
    addPending(disablingConnectorIds, connectorId)
    try {
      const result = await disableConnector(connectorId)
      if (result?.ok) {
        if (messageConnectorIds.includes(connectorId as MessageConnectorId)) {
          await loadConnectorConfig(connectorId as MessageConnectorId)
        }
        ElMessage.success(t('governance.toast.connectorDisabled'))
      } else if (result?.error) {
        ElMessage.error(result.error)
      }
    } finally {
      removePending(disablingConnectorIds, connectorId)
    }
  }

  const loadConnectorConfig = async (connectorId: MessageConnectorId) => {
    if (loadingConnectorConfigIds.value.has(connectorId) || savingConnectorIds.value.has(connectorId)) return null
    const before = JSON.stringify(connectorDrafts[connectorId])
    const epoch = connectorDraftEpochs.get(connectorId) || 0
    const clean = before === (connectorDraftBaselines.get(connectorId) || JSON.stringify(newConnectorDraft()))
    addPending(loadingConnectorConfigIds, connectorId)
    try {
      const result = await systemClient.connectorConfig(connectorId)
      if (epoch !== (connectorDraftEpochs.get(connectorId) || 0)) return result
      connectorConfigs[connectorId] = result
      if (!clean || before !== JSON.stringify(connectorDrafts[connectorId])) return result
      connectorDrafts[connectorId].enabled = result.enabled
      connectorDrafts[connectorId].botToken = ''
      connectorDrafts[connectorId].webhookSecret = ''
      connectorDrafts[connectorId].publicKey = ''
      connectorDrafts[connectorId].accountMode = result.accountMode || 'personal_bridge'
      connectorDrafts[connectorId].bridgeUrl = result.bridgeUrl || ''
      connectorDrafts[connectorId].bridgeProtocol = result.bridgeProtocol || 'generic'
      connectorDrafts[connectorId].bridgeToken = ''
      connectorDrafts[connectorId].clearBotToken = false
      connectorDrafts[connectorId].clearWebhookSecret = false
      connectorDrafts[connectorId].clearPublicKey = false
      connectorDrafts[connectorId].clearBridgeUrl = false
      connectorDrafts[connectorId].clearBridgeProtocol = false
      connectorDrafts[connectorId].clearBridgeToken = false
      connectorDraftBaselines.set(connectorId, JSON.stringify(connectorDrafts[connectorId]))
      if (connectorId === 'qq' || connectorId === 'wechat') await loadConnectorAccount(connectorId)
      return result
    } catch (error) {
      ElMessage.error(error instanceof Error ? describeError(error) : t('governance.toast.connectorConfigFailed', { connector: connectorId }))
      return null
    } finally {
      removePending(loadingConnectorConfigIds, connectorId)
    }
  }

  const clearConnectorSecret = (connectorId: MessageConnectorId, field: 'botToken' | 'webhookSecret' | 'publicKey' | 'bridgeUrl' | 'bridgeProtocol' | 'bridgeToken') => {
    const draft = connectorDrafts[connectorId]
    connectorDraftEpochs.set(connectorId, (connectorDraftEpochs.get(connectorId) || 0) + 1)
    credentialNotice.value = t('governance.credentialsDraftCleared')
    draft[field] = ''
    const clearFields = { botToken: 'clearBotToken', webhookSecret: 'clearWebhookSecret', publicKey: 'clearPublicKey', bridgeUrl: 'clearBridgeUrl', bridgeProtocol: 'clearBridgeProtocol', bridgeToken: 'clearBridgeToken' } as const
    draft[clearFields[field]] = true
  }

  const loadConnectorConfigs = async () => {
    await Promise.all(messageConnectorIds.map((connectorId) => loadConnectorConfig(connectorId)))
  }

  const saveConnectorConfig = async (connectorId: MessageConnectorId) => {
    if (savingConnectorIds.value.has(connectorId) || accountBusyIds.value.has(connectorId)) return
    const before = JSON.stringify(connectorDrafts[connectorId])
    const epoch = connectorDraftEpochs.get(connectorId) || 0
    const draft = connectorDrafts[connectorId]
    if (connectorId === 'discord' && draft.publicKey && !/^[0-9a-fA-F]{64}$/.test(draft.publicKey)) {
      ElMessage.warning(t('governance.toast.discordPublicKeyInvalid'))
      return
    }
    const payload: MessageConnectorConfigUpdate = { enabled: draft.enabled }
    if (draft.clearBotToken) payload.clearBotToken = true
    else if (draft.botToken.trim()) payload.botToken = draft.botToken.trim()
    if (connectorId === 'telegram') {
      if (draft.clearWebhookSecret) payload.clearWebhookSecret = true
      else if (draft.webhookSecret.trim()) payload.webhookSecret = draft.webhookSecret.trim()
    }
    if (connectorId === 'discord') {
      if (draft.clearPublicKey) payload.clearPublicKey = true
      else if (draft.publicKey.trim()) payload.publicKey = draft.publicKey.trim()
    }
    if (connectorId === 'qq' || connectorId === 'wechat') {
      payload.accountMode = 'personal_bridge'
      if (draft.clearBridgeUrl) payload.clearBridgeUrl = true
      else if (draft.bridgeUrl.trim()) payload.bridgeUrl = draft.bridgeUrl.trim()
      if (draft.clearBridgeProtocol) payload.clearBridgeProtocol = true
      else if (draft.bridgeProtocol.trim()) payload.bridgeProtocol = draft.bridgeProtocol.trim()
      if (draft.clearBridgeToken) payload.clearBridgeToken = true
      else if (draft.bridgeToken.trim()) payload.bridgeToken = draft.bridgeToken.trim()
    }
    addPending(savingConnectorIds, connectorId)
    try {
      const result = await systemClient.updateConnectorConfig(connectorId, payload)
      if (epoch === (connectorDraftEpochs.get(connectorId) || 0) && before === JSON.stringify(draft)) {
        connectorConfigs[connectorId] = result.config
        draft.enabled = result.config.enabled
        draft.botToken = ''
        draft.webhookSecret = ''
        draft.publicKey = ''
        draft.bridgeUrl = result.config.bridgeUrl || ''
        draft.bridgeProtocol = result.config.bridgeProtocol || 'generic'
        draft.bridgeToken = ''
        draft.clearBotToken = false
        draft.clearWebhookSecret = false
        draft.clearPublicKey = false
        draft.clearBridgeUrl = false
        draft.clearBridgeProtocol = false
        draft.clearBridgeToken = false
        connectorDraftBaselines.set(connectorId, JSON.stringify(draft))
        credentialNotice.value = ''
      } else credentialNotice.value = t('governance.credentialsDraftChanged')
    } catch (error) {
      ElMessage.error(error instanceof Error ? describeError(error) : t('governance.toast.connectorSaveFailed'))
      removePending(savingConnectorIds, connectorId)
      return
    }
    // Persistence and readiness are separate outcomes. A probe cannot undo a save.
    try {
      const probe = await probeConnectorItem(connectorId, false)
      if (probe?.ok) ElMessage.success(t('governance.toast.connectorSaved', { name: connectorDisplayName(connectorId), status: connectorProbeStatusLabel(probe) }))
      else if (probe) ElMessage.warning(t('governance.toast.connectorSavedBut', { name: connectorDisplayName(connectorId), status: connectorProbeStatusLabel(probe) }))
      else ElMessage.warning(t('governance.toast.connectorSavedPending', { name: connectorDisplayName(connectorId) }))
      await loadConnectors()
    } catch (error) {
      ElMessage.warning(`${t('governance.toast.connectorSavedPending', { name: connectorDisplayName(connectorId) })} · ${describeError(error)}`)

    } finally {
      removePending(savingConnectorIds, connectorId)
    }
  }

  const accountStateLabel = (state: string) => ({
    connected: t('governance.account.connected'),
    awaiting_scan: t('governance.account.awaitingScan'),
    signed_out: t('governance.account.signedOut'),
    error: t('governance.account.error'),
  }[state] || state)

  const qqBridgeStateLabel = computed(() => {
    const state = qqBridge.value?.state || 'not_installed'
    return ({
      not_installed: t('governance.bridge.notInstalled'),
      installed: t('governance.bridge.installed'),
      starting: t('governance.bridge.starting'),
      awaiting_scan: t('governance.bridge.awaitingScan'),
      connected: t('governance.bridge.connected'),
      failed: t('governance.bridge.failed'),
      stopped: t('governance.bridge.stopped'),
    } as Record<string, string>)[state] || state
  })

  const qqBridgeTagType = computed(() => {
    const state = qqBridge.value?.state || 'not_installed'
    if (state === 'connected') return 'success'
    if (state === 'awaiting_scan' || state === 'starting') return 'warning'
    if (state === 'failed') return 'danger'
    return 'info'
  })

  const withBridgeBusy = async (action: () => Promise<unknown>, success?: string) => {
    if (bridgeBusy.value) return
    bridgeBusy.value = true
    try {
      await action()
      if (success) ElMessage.success(success)
    } catch (error) {
      ElMessage.error(error instanceof Error ? describeError(error) : t('governance.toast.bridgeOperationFailed'))
    } finally {
      bridgeBusy.value = false
      await loadConnectors().catch(() => undefined)
    }
  }

  const installManagedBridge = () => withBridgeBusy(async () => {
    await ElMessageBox.confirm(
      t('governance.confirm.bridgeRiskMessage'),
      t('governance.confirm.bridgeRiskTitle'),
      { type: 'warning', confirmButtonText: t('governance.confirm.bridgeRiskConfirm'), cancelButtonText: t('governance.common.cancel') },
    )
    await installQqBridge(true)
  }, t('governance.bridge.installed'))

  const startManagedBridge = () => withBridgeBusy(async () => {
    const result = await startQqBridge()
    const hint = (result as { bridge?: { loginHint?: string } } | undefined)?.bridge?.loginHint
    ElMessage.success(hint || t('governance.toast.bridgeStarted'))
  }, undefined)

  const refreshManagedBridge = () => withBridgeBusy(() => loadQqBridge(), undefined)
  const signServerDraft = ref('')
  watch(() => qqBridge.value?.signServerUrl, (url) => { signServerDraft.value = url || '' }, { immediate: true })
  const saveSignServer = () => withBridgeBusy(async () => {
    await setQqBridgeSignServer(signServerDraft.value.trim())
  }, t('governance.toast.signServerSaved'))
  const stopManagedBridge = () => withBridgeBusy(() => stopQqBridge(), t('governance.bridge.stopped'))
  const logoutManagedBridge = () => withBridgeBusy(() => logoutQqBridge(), t('governance.toast.bridgeLoggedOut'))

  // While the bridge waits for a QR scan the state only changes on the backend,
  // so poll gently instead of making the user press the refresh button.
  let bridgePollTimer: ReturnType<typeof setTimeout> | null = null
  let bridgePollInFlight = false
  let bridgePollAttempts = 0
  const bridgePollingError = ref('')
  const stopBridgePolling = () => {
    if (bridgePollTimer !== null) clearTimeout(bridgePollTimer)
    bridgePollTimer = null
  }
  const syncBridgePolling = () => {
    stopBridgePolling()
    const pending = ['awaiting_scan', 'starting'].includes(qqBridge.value?.state || '')
    if (!shouldPollBridge() || !pending || bridgePollInFlight) return
    if (bridgePollAttempts >= 60) { bridgePollingError.value = t('governance.bridgePollLimit'); return }
    bridgePollTimer = setTimeout(async () => {
      bridgePollTimer = null
      if (!shouldPollBridge()) return
      bridgePollInFlight = true
      bridgePollAttempts += 1
      try { await loadQqBridge() } catch { /* request state carries the error */ }
      finally { bridgePollInFlight = false; syncBridgePolling() }
    }, 5000)
  }

  watch(() => qqBridge.value?.state, syncBridgePolling)

  const loginPersonalAccount = async (connectorId: 'qq' | 'wechat') => {
    addPending(accountBusyIds, connectorId)
    try { const account = await loginConnectorAccount(connectorId); if (account) ElMessage.success(account.loginUrl ? t('governance.toast.loginCreated') : t('governance.toast.connectionState', { state: accountStateLabel(account.loginState) })) } catch (error) { ElMessage.error(error instanceof Error ? describeError(error) : t('governance.toast.loginFailed')) } finally { removePending(accountBusyIds, connectorId); await loadConnectors().catch(() => undefined) }
  }
  const refreshPersonalAccount = async (connectorId: 'qq' | 'wechat') => {
    addPending(accountBusyIds, connectorId)
    try { await refreshConnectorAccount(connectorId) } finally { removePending(accountBusyIds, connectorId); await loadConnectors().catch(() => undefined) }
  }
  const logoutPersonalAccount = async (connectorId: 'qq' | 'wechat') => {
    addPending(accountBusyIds, connectorId)
    try { await logoutConnectorAccount(connectorId); ElMessage.success(t('governance.toast.accountLoggedOut')) } finally { removePending(accountBusyIds, connectorId); await loadConnectors().catch(() => undefined) }
  }

  const unbindPersonalAccount = async (connectorId: 'qq' | 'wechat') => {
    if (savingConnectorIds.value.has(connectorId) || accountBusyIds.value.has(connectorId)) return
    try {
      await ElMessageBox.confirm(t('governance.confirm.unbindMessage'), t('governance.confirm.unbindTitle'), {
        type: 'warning',
        confirmButtonText: t('governance.confirm.unbindConfirm'),
        cancelButtonText: t('governance.common.cancel'),
      })
    } catch {
      return
    }
    if (savingConnectorIds.value.has(connectorId) || accountBusyIds.value.has(connectorId)) return
    addPending(accountBusyIds, connectorId)
    try {
      connectorDraftEpochs.set(connectorId, (connectorDraftEpochs.get(connectorId) || 0) + 1)
      const result = await systemClient.unbindConnectorAccount(connectorId)
      connectorConfigs[connectorId] = result.config
      connectorAccounts.value[connectorId] = result.account
      const draft = connectorDrafts[connectorId]
      draft.enabled = result.config.enabled
      draft.bridgeUrl = result.config.bridgeUrl || ''
      draft.bridgeProtocol = result.config.bridgeProtocol || 'generic'
      draft.bridgeToken = ''
      draft.clearBridgeUrl = false
      draft.clearBridgeProtocol = false
      draft.clearBridgeToken = false
      await loadConnectors()
      ElMessage.success(t('governance.toast.bridgeCleared'))
    } catch (error) {
      ElMessage.error(error instanceof Error ? describeError(error) : t('governance.toast.bridgeClearFailed'))
    } finally {
      removePending(accountBusyIds, connectorId)
    }
  }

  // One typed contract for every connector pane; see connector-pane.ts.
  const connectorPaneApi = computed<ConnectorPaneApi>(() => ({
    connectorConfigs,
    connectorDrafts,
    connectorAccounts: connectorAccounts.value,
    qqBridge: qqBridge.value,
    qqBridgeStateLabel: qqBridgeStateLabel.value,
    qqBridgeTagType: qqBridgeTagType.value,
    bridgeBusy: bridgeBusy.value,
    signServerDraft: signServerDraft.value,
    loadingConnectorConfigIds: loadingConnectorConfigIds.value,
    savingConnectorIds: savingConnectorIds.value,
    probingConnectorIds: probingConnectorIds.value,
    accountBusyIds: accountBusyIds.value,
    retryingDeliveryKeys: retryingDeliveryKeys.value,
    cancellingEventIds: cancellingEventIds.value,
    resolvingEventIds: resolvingEventIds.value,
    connectorProbeRequest,
    connectorDeliveriesRequest,
    connectorDisplayName,
    connectorProbeSnapshot,
    connectorProbeStatusLabel,
    connectorProbeTagType,
    connectorRecoverySnapshot,
    formatRecoveryTime,
    connectorDeliveryRows,
    connectorDeliveryStatusLabel,
    accountStateLabel,
    setSignServerDraft: (value: string) => { signServerDraft.value = value },
    copyConnectorWebhookPath,
    loadConnectorConfig,
    probeConnectorItem,
    saveConnectorConfig,
    loadConnectorDeliveries,
    clearConnectorSecret,
    installManagedBridge,
    startManagedBridge,
    refreshManagedBridge,
    stopManagedBridge,
    logoutManagedBridge,
    saveSignServer,
    // The pane only renders these for qq/wechat; the cast keeps the contract flat.
    loginPersonalAccount: (connectorId) => loginPersonalAccount(connectorId as 'qq' | 'wechat'),
    refreshPersonalAccount: (connectorId) => refreshPersonalAccount(connectorId as 'qq' | 'wechat'),
    logoutPersonalAccount: (connectorId) => logoutPersonalAccount(connectorId as 'qq' | 'wechat'),
    unbindPersonalAccount: (connectorId) => unbindPersonalAccount(connectorId as 'qq' | 'wechat'),
    retryDeliveryItem,
    cancelConnectorEventItem,
    resolveConnectorEventItem,
  }))

  const resetBridgePolling = () => {
    bridgePollAttempts = 0
    bridgePollingError.value = ''
  }

  return {
    connectorRows,
    connectorSummary,
    connectorMutationError,
    disablingConnectorIds,
    disableConnectorItem,
    connectorPaneApi,
    deliveryNotice,
    deliveryRecoveryRows,
    connectorDeliveryStatusLabel,
    queryingDeliveryKeys,
    queryUnknownDelivery,
    uncertainDeliveries,
    retryingDeliveryKeys,
    retryDeliveryItem,
    resolvingEventIds,
    resolveConnectorEventItem,
    credentialNotice,
    bridgePollingError,
    loadConnectorConfigs,
    refreshUnknownDeliveries,
    resetBridgePolling,
    syncBridgePolling,
    stopBridgePolling,
  }
}
