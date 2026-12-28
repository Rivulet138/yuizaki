import { logger } from '@/logger'
import { watch, type WatchStopHandle } from 'vue'
import type { PetCompanionIdleProfile } from '@/../shared/pet-control'
import { legacyDirectiveToAvatarCommand } from '@/../shared/avatar-command'
import { resolveCompanionEmbodimentDelivery, type CompanionEmbodimentIntent } from '@/../shared/companion-embodiment'
import { useChatStore } from '@/stores/chatStore'
import { useCompanionStore } from '@/stores/companionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { petControlClient, systemClient } from '@/api/client'
import { parseProactiveOpportunityIdentity } from '@/../shared/proactive'
import { currentLocale, t } from '@/i18n'
import { ElMessage } from 'element-plus'
import { hasUnauthorizedMarker } from '@/api/clients/http-client'
import { useProactiveControls } from './useProactiveControls'
import {
  createCompanionRuntimeController,
  installCompanionRuntimeController,
  type CompanionRuntimeSinkName,
  type CompanionRuntimeController,
  type ProactivePollResult,
} from '../runtime/companionRuntime'

let runtimeController: CompanionRuntimeController | null = null
let runtimeVisibilityHandler: (() => void) | null = null
let stopPetLinkWatcher: WatchStopHandle | null = null
let companionProjectionTail: Promise<void> = Promise.resolve()
let companionProjectionSequence = 0
let idleProfileSequence = 0
export const reportCompanionRuntimeSinkError = (failure: { sink: CompanionRuntimeSinkName; message: string }) => {
  const payload = {
    event: 'companion_runtime.sink_failure',
    ...failure,
  }
  if (hasUnauthorizedMarker(failure.message)) {
    logger.warn('[CompanionRuntime] sink unavailable without control authorization', payload)
    return
  }
  logger.error('[CompanionRuntime] sink delivery failed', payload)
}

export const reportCompanionRuntimePollResult = (result: ProactivePollResult) => {
  if (typeof result !== 'object' || result.status === 'delivered') return
  const payload = { event: 'companion_runtime.poll_delivery', ...result }
  if (result.status === 'failed') logger.error('[CompanionRuntime] proactive delivery failed', payload)
  else logger.warn('[CompanionRuntime] proactive delivery partial', payload)
}

export function useCompanionRuntimeBridge() {
  const companionStore = useCompanionStore()
  const chatStore = useChatStore()
  const workspaceStore = useWorkspaceStore()
  const proactiveControls = useProactiveControls()
  let avatarCommandSequence = 0
  const avatarCommandStreamId = `companion:${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`
  const createAutomationAvatarCommand = (directive: Parameters<typeof legacyDirectiveToAvatarCommand>[0]) => {
    const sequence = avatarCommandSequence++
    return legacyDirectiveToAvatarCommand(directive, {
      id: `companion-avatar-${Date.now()}-${sequence}`,
      streamId: avatarCommandStreamId,
      sequence,
      issuedAt: Date.now(),
      priority: 40,
      interrupt: 'replace',
    })
  }
  const runtimeSinks = {
    embodiment: (intent: CompanionEmbodimentIntent) => {
      const resolved = resolveCompanionEmbodimentDelivery(intent)
      // Keep semantic waiting visible, but never forward an active animation
      // state when the platform/user requested reduced motion.
      const behavior = resolved.motionAllowed
        ? resolved.behavior
        : resolved.behavior === 'waiting' ? 'waiting' : 'idle'
      return petControlClient.setBehaviorState(
        behavior,
        resolved.durationMs,
        { source: 'automation' as const },
      )
    },
    behavior: (state: Parameters<typeof petControlClient.setBehaviorState>[0], durationMs?: number) =>
      petControlClient.setBehaviorState(state, durationMs, { source: 'automation' as const }),
    emotion: async (emotionId: string, context: { signal: AbortSignal; eventVersion: string }) => {
      const command = createAutomationAvatarCommand({
        expressionMix: [],
        parameterOverrides: [],
        intensity: 1,
        durationMs: 1800,
      })
      command.actions.unshift({ type: 'affect', emotion: emotionId, intensity: 1, decayMs: 1800 })
      await petControlClient.triggerAvatarCommand(command, { source: 'automation' as const, ...context })
    },
    motion: async (group: string, context: { signal: AbortSignal; eventVersion: string }) => {
      await petControlClient.triggerAvatarCommand(createAutomationAvatarCommand({
        expressionMix: [],
        parameterOverrides: [],
        motion: { group, index: 0 },
        intensity: 1,
        durationMs: 1000,
      }), { source: 'automation' as const, ...context })
    },
    advice: (message: string) => { chatStore.appendLocalAdvice(message, 'heartbeat') },
    notification: (message: string) => chatStore.addNotification(message),
  }

  if (!runtimeController) {
    runtimeController = createCompanionRuntimeController({
      pollSnapshot: () => systemClient.companionRuntime(8),
      isAvailable: () => true,
      readDoNotDisturb: async () => {
        try {
          const state = await petControlClient.getState()
          return state.doNotDisturb || proactiveControls.settings.value.dnd
        } catch {
          return true
        }
      },
      getWorkspaceId: () => workspaceStore.activeWorkspaceId,
      isPetLinkEnabled: () => chatStore.chatOptions.pet_link_enabled !== false,
      getLocale: () => currentLocale.value,
      authorizeOpportunity: async (candidate, snapshot) => {
        const identity = parseProactiveOpportunityIdentity(candidate)
        if (!identity || snapshot.active_workspace_id !== workspaceStore.activeWorkspaceId) return false
        if (!await proactiveControls.load() || snapshot.active_workspace_id !== workspaceStore.activeWorkspaceId) return false
        if (!proactiveControls.allows(identity.sourceKind)) return false
        const frame = proactiveControls.visibleFrames.value.find((item) =>
          item.frameId === identity.frameId
          && item.workspaceId === workspaceStore.activeWorkspaceId,
        )
        if (!frame || frame.expiresAt * 1_000 <= Date.now()) return false
        controller?.configure({
          cooldownMs: proactiveControls.settings.value.cooldownSeconds * 1_000,
          frequencyBudget: proactiveControls.settings.value.dailyBudget,
          frequencyWindowMs: 24 * 60 * 60_000,
        })
        return true
      },
      sinks: runtimeSinks,
      onSinkError: reportCompanionRuntimeSinkError,
      onPollResult: reportCompanionRuntimePollResult,
      reportOpportunityOutcome: async (jobId, requestId, outcome, reason) => {
        const result = await systemClient.resolveCompanionOpportunity(jobId, {
          request_id: requestId,
          outcome,
          ...(reason ? { reason } : {}),
        })
        if (result.ok && outcome === 'delivered') proactiveControls.feedbackDeliveryRevision.value += 1
      },
    })
    installCompanionRuntimeController(runtimeController)
  }
  const controller = runtimeController
  controller.configure({
    sinks: runtimeSinks,
    isPetLinkEnabled: () => chatStore.chatOptions.pet_link_enabled !== false,
  })
  if (!stopPetLinkWatcher) {
    stopPetLinkWatcher = watch(
      () => chatStore.chatOptions.pet_link_enabled,
      () => { void controller.refreshPresentation() },
    )
  }

  const startCompanionRuntime = (isAvailable: () => boolean) => {
    controller.configure({ isAvailable })
    controller.start()
    if (runtimeVisibilityHandler === null) {
      runtimeVisibilityHandler = () => {
        const visible = document.visibilityState !== 'hidden'
        controller.setPollingEnabled(visible)
        if (visible && controller.isStarted()) void controller.pollOnce()
      }
      document.addEventListener('visibilitychange', runtimeVisibilityHandler)
    }
    runtimeVisibilityHandler()
  }

  const stopCompanionRuntime = () => {
    if (runtimeVisibilityHandler !== null) {
      document.removeEventListener('visibilitychange', runtimeVisibilityHandler)
      runtimeVisibilityHandler = null
    }
    controller.stop()
  }
  const pollCompanionOnce = () => controller.pollOnce()
  const buildIdleProfileFromCompanion = (): PetCompanionIdleProfile | null => {
    const companion = companionStore.activeCompanion
    if (!companion) {
      return null
    }

    return {
      supportStyle: companion.support_style ?? null,
      mood: companion.emotion_state ?? null,
      energy: companion.energy_state ?? null,
      affinity: companion.affinity_state ?? null,
      trust: companion.trust_state ?? null,
      intimacy: companion.intimacy_state ?? null,
      interruptibility: companion.interruptibility_state ?? null,
      fatigue: companion.fatigue_state ?? null,
    }
  }

  const syncCompanionIdleProfile = async () => {
    const sequence = ++idleProfileSequence
    const workspaceId = workspaceStore.activeWorkspaceId
    const companion = companionStore.activeCompanion
    const baseProfile = buildIdleProfileFromCompanion()
    if (!baseProfile) {
      return
    }
    const isCurrent = () => sequence === idleProfileSequence && workspaceId === workspaceStore.activeWorkspaceId
      && companion === companionStore.activeCompanion

    try {
      const runtime = await systemClient.companionRuntime(4)
      if (!isCurrent()) return
      if (runtime.active_workspace_id !== workspaceId || runtime.active_companion?.id !== companion?.id) {
        await petControlClient.updateCompanionIdleProfile(baseProfile)
        return
      }
      const summary = runtime.relationship?.summary
      await petControlClient.updateCompanionIdleProfile({
        ...baseProfile,
        mood: runtime.companion_state?.mood ?? baseProfile.mood,
        energy: runtime.companion_state?.energy ?? baseProfile.energy,
        trust: runtime.companion_state?.trust ?? baseProfile.trust,
        intimacy: runtime.companion_state?.intimacy ?? baseProfile.intimacy,
        interruptibility: runtime.companion_state?.interruptibility ?? baseProfile.interruptibility,
        fatigue: runtime.companion_state?.fatigue ?? baseProfile.fatigue,
        relationshipStage: summary?.relationship_stage,
        relationshipTrend: summary?.relationship_trend,
        recentTrustShiftCount: summary?.recent_trust_shift_count,
        recentGratitudeCount: summary?.recent_gratitude_count,
      })
    } catch (error) {
      if (!isCurrent()) return
      logger.warn('Failed to sync relationship runtime idle profile, using companion fallback:', error)
      try {
        await petControlClient.updateCompanionIdleProfile(baseProfile)
      } catch (fallbackError) {
        logger.warn('Failed to sync companion idle profile:', fallbackError)
      }
    }
  }

  const applyActiveCompanionRuntime = () => {
    const workspaceId = workspaceStore.activeWorkspaceId
    const companion = companionStore.activeCompanion
    const sequence = ++companionProjectionSequence
    const isCurrent = () => sequence === companionProjectionSequence && workspaceId === workspaceStore.activeWorkspaceId
      && companion === companionStore.activeCompanion
    chatStore.setCompanionPersonaPrompt(companion?.persona_prompt || null)
    const projection = companionProjectionTail.then(async () => {
      if (!companion || !isCurrent()) return
      if (companion.model_id) {
        const modelType = companion.model_type === 'live2d' || companion.model_type === 'vrm' ? companion.model_type : undefined
        try {
          await petControlClient.setModelSelection(companion.model_id, modelType)
        } catch (error) {
          logger.warn('Failed to sync companion model selection:', error)
        }
      }
      if (!isCurrent()) return
      await syncCompanionIdleProfile()
    })
    companionProjectionTail = projection.catch(() => undefined)
    return projection
  }

  let companionBindingTail: Promise<void> = Promise.resolve()
  const handleCompanionChange = (companionId: string) => {
    const workspaceId = workspaceStore.activeWorkspaceId
    // The orchestrator applies the active workspace's acknowledged binding.
    // Failed writes or writes to a workspace left in the meantime do not switch the pet locally.
    companionBindingTail = companionBindingTail.then(async () => {
      await workspaceStore.updateWorkspaceRemote(workspaceId, { companion_profile_id: companionId })
    }).catch(error => {
      logger.error('Failed to update workspace companion binding', error)
      if (workspaceStore.activeWorkspaceId === workspaceId) ElMessage.error(t('dialogs.workspace.saveFailed'))
    })
    return companionBindingTail
  }

  return {
    applyActiveCompanionRuntime,
    buildIdleProfileFromCompanion,
    handleCompanionChange,
    syncCompanionIdleProfile,
    runtimeState: controller.state,
    presentationState: controller.presentationState,
    startCompanionRuntime,
    stopCompanionRuntime,
    pollCompanionOnce,
  }
}
