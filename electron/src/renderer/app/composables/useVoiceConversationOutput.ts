import { legacyDirectiveToAvatarCommand, type AvatarCommand } from '@/../shared/avatar-command'
import { PetSentenceEmotionScheduler, type PetTtsPlaybackStartedDetail } from '@/pet-sentence-emotion-scheduler'
import type { chatClient } from '@/api/client'
import type { useChatStore } from '@/stores/chatStore'
import { petControl } from '@/utils/petControl'
import type { RealtimeVoiceEventMap } from '@/audio/realtime-voice'
import { getCompanionInterruptionEpoch, publishCompanionJobEvent } from '../runtime/companionRuntime'
import { matchesRealtimeVoiceTurnScope } from '../runtime/realtimeVoiceEventBridge'
import type { useVoiceConversationDiagnostics } from './useVoiceConversationDiagnostics'
import { hasCompleteRealtimeIdentity } from './useVoiceConversationInput'

interface PetControlPayload {
  emotion_id?: string
  motion_group?: string
  motion_index?: number
  expression_name?: string
  model_id?: string | null
  model_type?: 'live2d' | 'vrm'
  expression_mix?: Array<{ expression: string; weight?: number }>
  parameter_overrides?: Array<{ id: string; value: number; weight?: number }>
  expressionMix?: Array<{ expression: string; weight?: number }>
  parameterOverrides?: Array<{ id: string; value: number; weight?: number }>
  motion?: { group: string; index?: number }
  intensity?: number
  duration_ms?: number
  durationMs?: number
  avatar_command?: unknown
}

type VoiceDiagnostics = ReturnType<typeof useVoiceConversationDiagnostics>
type VoiceSocket = ReturnType<typeof chatClient.getSocketClient>

export function useVoiceConversationOutput(
  chatStore: ReturnType<typeof useChatStore>,
  diagnostics: VoiceDiagnostics,
  isCurrentRealtimeScope: (scope: { workspaceId: string; sessionId: string; interruptionEpoch: number }) => boolean,
) {
  const chatState = chatStore.state
  const sentenceEmotionScheduler = new PetSentenceEmotionScheduler()
  let realtimeLipSyncForwardingActive = false
  let avatarCommandSequence = 0
  const avatarCommandStreamId = `voice:${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`
  const { realtimeEventBridge } = diagnostics

  const refreshPetControlContext = async (): Promise<void> => {
    try {
      const [catalog, runtime] = await Promise.all([
        petControl.getCatalog(),
        petControl.getAvatarCapabilities().catch(() => null),
      ])
      const activeModel = catalog.models.find((model) => model.id === catalog.activeModelId)
      const capabilities = runtime?.success ? runtime.capabilities : null
      const hasMatchingRuntime = Boolean(
        capabilities
        && catalog.activeModelId
        && capabilities.modelId === catalog.activeModelId,
      )
      // Catalog data is for model selection and display. LLM action capabilities
      // must come from the one model currently loaded by the runtime.
      const activeCapabilities = hasMatchingRuntime ? capabilities : null
      const models = catalog.models.map((model) => ({ id: model.id, type: model.type }))
      const avatarPrompt = activeCapabilities ? activeModel?.promptContext ?? '' : ''

      chatStore.setPetControlContext({
        models,
        emotions: activeCapabilities
          ? (activeModel?.emotions ?? []).map((emotion) => emotion.id)
          : [],
        motionGroups: activeCapabilities ? activeCapabilities.motions.map((motion) => motion.group) : [],
        motionOptions: activeCapabilities
          ? activeCapabilities.motions.map((motion) => ({ group: motion.group, index: motion.index }))
          : [],
        expressions: activeCapabilities?.expressions ?? [],
        parameters: activeCapabilities?.parameters.map((parameter) => ({ id: parameter.id, min: parameter.min, max: parameter.max })) ?? [],
        capabilityRevision: activeCapabilities?.revision,
        modelType: activeCapabilities?.modelType,
        modelId: activeCapabilities?.modelId ?? null,
        actions: activeCapabilities?.actions ?? {
          behavior: false,
          affect: false,
          gaze: false,
          motion: false,
          expression: false,
          parameterPatch: false,
          viseme: false,
          cancel: false,
        },
        viseme: activeCapabilities?.actions.viseme ?? false,
        avatarPrompt,
      })
    } catch (error) {
      chatStore.setPetControlContext({
        models: [],
        emotions: [],
        motionGroups: [],
        motionOptions: [],
        expressions: [],
        parameters: [],
        modelId: null,
        actions: {
          behavior: false,
          affect: false,
          gaze: false,
          motion: false,
          expression: false,
          parameterPatch: false,
          viseme: false,
          cancel: false,
        },
        viseme: false,
        avatarPrompt: '',
      })
      console.warn('[LLM Pet Control] failed to load pet control context:', error)
    }
  }

  const onLlmControl = async (event: Event) => {
    if (chatStore.chatOptions.pet_link_enabled === false) return
    const payload = (event as CustomEvent<PetControlPayload>).detail
    if (!payload) return

    try {
      const primaryExpressionFromMix = Array.isArray(payload.expression_mix)
        ? [...payload.expression_mix].filter((item) => item?.expression).sort((a, b) => (b.weight ?? 1) - (a.weight ?? 1))[0]?.expression
        : Array.isArray(payload.expressionMix)
          ? [...payload.expressionMix].filter((item) => item?.expression).sort((a, b) => (b.weight ?? 1) - (a.weight ?? 1))[0]?.expression
          : undefined

      const resolvedExpression = payload.expression_name || primaryExpressionFromMix
      const expressionMix = payload.expression_mix ?? payload.expressionMix
      const parameterOverrides = payload.parameter_overrides ?? payload.parameterOverrides
      const durationMs = payload.duration_ms ?? payload.durationMs
      const expressionMixItems = Array.isArray(expressionMix)
        ? expressionMix.filter((item) => Boolean(item?.expression))
        : []
      const normalizedExpressionMix = expressionMixItems.length > 0
        ? expressionMixItems
        : resolvedExpression
          ? [{ expression: resolvedExpression, weight: payload.intensity ?? 1 }]
          : []
      const normalizedParameterOverrides = Array.isArray(parameterOverrides)
        ? parameterOverrides.filter((item) => Boolean(item?.id) && Number.isFinite(item?.value))
        : []
      const hasAvatarCommand = Boolean(payload.avatar_command && typeof payload.avatar_command === 'object')

      if (payload.model_id || payload.model_type) {
        await petControl.setModelSelection(payload.model_id ?? null, payload.model_type)
        await refreshPetControlContext()
      }

      const motionGroup = payload.motion_group ?? payload.motion?.group
      const motionIndex = payload.motion_index ?? payload.motion?.index ?? 0
      const hasLegacyEmbodiment = Boolean(
        payload.emotion_id
        || motionGroup
        || normalizedExpressionMix.length > 0
        || normalizedParameterOverrides.length > 0,
      )
      if (hasAvatarCommand || hasLegacyEmbodiment) {
        const sequence = avatarCommandSequence
        avatarCommandSequence += 1
        const directive = {
          expressionMix: normalizedExpressionMix,
          parameterOverrides: normalizedParameterOverrides,
          ...(motionGroup ? { motion: { group: motionGroup, index: motionIndex } } : {}),
          intensity: payload.intensity ?? 1,
          durationMs: durationMs ?? 1800,
        }
        const command =
          payload.avatar_command && typeof payload.avatar_command === 'object'
            ? (payload.avatar_command as AvatarCommand)
            : legacyDirectiveToAvatarCommand(directive, {
                id: `agent-avatar-${Date.now()}-${sequence}`,
                streamId: avatarCommandStreamId,
                sequence,
                issuedAt: Date.now(),
                capabilityRevision: chatStore.getPetControlContext()?.capabilityRevision,
                interrupt: 'replace',
              })
        if (!payload.avatar_command && payload.emotion_id) {
          command.actions.unshift({
            type: 'affect',
            emotion: payload.emotion_id,
            intensity: payload.intensity ?? 1,
            decayMs: durationMs ?? 1800,
          })
        }
        await petControl.triggerAvatarCommand(command, {
          source: 'automation',
        })
      }

      window.dispatchEvent(
        new CustomEvent('pet:llm-control-applied', {
          detail: {
            emotion_id: payload.emotion_id,
            motion_group: payload.motion_group,
            motion_index: payload.motion_index,
            expression_name: resolvedExpression,
            model_id: payload.model_id,
            model_type: payload.model_type,
            parameter_overrides: payload.parameter_overrides,
            intensity: payload.intensity,
            duration_ms: durationMs,
          },
        }),
      )
    } catch (error) {
      console.warn('[LLM Pet Control] failed to apply pet control payload:', payload, error)
    }
  }

  const onAudioStarted = (event: Event) => {
    chatState.isTTSPlaying = true
    chatState.isSpeaking = true
    const detail = (event as CustomEvent<PetTtsPlaybackStartedDetail>).detail
    if (detail?.petLinkEnabled === false) {
      sentenceEmotionScheduler.cancel()
      return
    }
    sentenceEmotionScheduler.schedule(detail?.sentenceEmotionCues ?? [], {
      text: detail?.text,
      audioDurationMs: detail?.durationMs,
    })
  }

  const stopAudioPlaybackState = () => {
    chatState.isTTSPlaying = false
    chatState.isSpeaking = false
    sentenceEmotionScheduler.cancel()
  }

  const listenToConversation = (
    socketClient: VoiceSocket,
    onRealtimeStatus: (payload: RealtimeVoiceEventMap['status']) => void,
    onSpeechStart: () => void,
  ) => {
    realtimeEventBridge.listen('status', onRealtimeStatus)
    realtimeEventBridge.listen('input-partial', (payload) => {
      if (!isCurrentRealtimeScope(payload)) return
      const { text } = payload
      chatStore.applyRealtimeInputPartial(text)
    })
    realtimeEventBridge.listen('speech-start', onSpeechStart)
    realtimeEventBridge.listen('assistant-delta', (payload) => {
      if (!isCurrentRealtimeScope(payload)) return
      const { text } = payload
      chatStore.applyRealtimeAssistantDelta(text)
    })
    realtimeEventBridge.listen('turn-complete', (turn) => {
      const identity = chatStore.getCurrentRealtimeIdentity()
      if (!hasCompleteRealtimeIdentity(identity) || !hasCompleteRealtimeIdentity(turn)) return
      if (!matchesRealtimeVoiceTurnScope(turn, {
        workspaceId: chatState.currentWorkspaceId,
        sessionId: chatState.currentSessionId,
        ...identity,
      })) return
      if (socketClient.isConnected()) {
        socketClient.sendClientTiming('realtime_turn_complete', {
          elapsedMs: turn.elapsedMs,
          sessionId: turn.sessionId,
          generationId: turn.generationId,
        })
      }
      void chatStore.completeRealtimeTurn(turn)
    })
    realtimeEventBridge.listen('agent-result', ({ petControl, ...scope }) => {
      if (!isCurrentRealtimeScope(scope)) return
      if (!petControl || typeof petControl !== 'object') return
      window.dispatchEvent(new CustomEvent('pet:llm-control', {
        detail: {
          ...petControl,
          petLinkEnabled: chatStore.chatOptions.pet_link_enabled !== false,
        },
      }))
    })
  }

  const listenToRealtimeEffects = (socketClient: VoiceSocket) => {
    realtimeEventBridge.listen('companion-event', (event) => {
      void publishCompanionJobEvent(event, {
        workspaceId: chatState.currentWorkspaceId,
        sessionId: chatState.currentSessionId,
        interruptionEpoch: getCompanionInterruptionEpoch(),
      })
    })
    realtimeEventBridge.listen('connect', ({ elapsedMs }) => {
      if (socketClient.isConnected()) {
        socketClient.sendClientTiming('realtime_connect', { elapsedMs })
      }
    })
    realtimeEventBridge.listen('response-start', ({ elapsedMs }) => {
      if (socketClient.isConnected()) {
        socketClient.sendClientTiming('realtime_speech_to_response', {
          elapsedMs,
        })
      }
    })
    realtimeEventBridge.listen('transcript-stable', ({ elapsedMs }) => {
      if (socketClient.isConnected()) {
        socketClient.sendClientTiming('realtime_transcript_stable', { elapsedMs })
      }
    })
    realtimeEventBridge.listen('empty-input', diagnostics.recordEmptyInput)
    realtimeEventBridge.listen('comfort-signal', diagnostics.recordComfortSignal)
    realtimeEventBridge.listen('playback-start', ({ elapsedMs }) => {
      const runId = diagnostics.runId
      chatStore.setRealtimePlayback(true)
      if (runId) diagnostics.recordFirstAudio(runId, elapsedMs)
      if (socketClient.isConnected()) {
        socketClient.sendClientTiming('realtime_speech_to_playback', {
          elapsedMs,
        })
      }
    })
    realtimeEventBridge.listen('playback-end', () => {
      chatStore.setRealtimePlayback(false)
    })
    realtimeEventBridge.listen('playback-stop', ({ elapsedMs }) => {
      chatStore.setRealtimePlayback(false)
      if (socketClient.isConnected()) socketClient.sendClientTiming('realtime_playback_stop', { elapsedMs })
    })
    realtimeEventBridge.listen('playback-recovery', ({ elapsedMs, ok, recovered, recoveryLatencyMs, playbackUnderruns }) => {
      if (!ok) chatStore.setRealtimePlayback(false)
      if (socketClient.isConnected()) {
        socketClient.sendClientTiming('realtime_playback_recovery', {
          elapsedMs,
          ok,
          recovered,
          recoveryLatencyMs,
          playbackUnderruns,
        })
      }
    })
    realtimeEventBridge.listen('provider-cancel', ({ elapsedMs }) => {
      if (socketClient.isConnected()) socketClient.sendClientTiming('realtime_provider_cancel', { elapsedMs })
    })
    realtimeEventBridge.listen('lip-sync-level', ({ level, active }) => {
      const petLinkEnabled = chatStore.chatOptions.pet_link_enabled !== false
      if (!petLinkEnabled) {
        stopLipSync()
        return
      }
      const pet = window.petApi?.pet
      if (!pet) return
      if (active) {
        pet.setRealtimeLipSync(level, true)
        realtimeLipSyncForwardingActive = true
      } else if (realtimeLipSyncForwardingActive) {
        pet.setRealtimeLipSync(0, false)
        realtimeLipSyncForwardingActive = false
      }
    })
    realtimeEventBridge.listen('interrupt-ack', ({ elapsedMs }) => {
      chatStore.setRealtimePlayback(false)
      if (socketClient.isConnected()) {
        socketClient.sendClientTiming('realtime_interrupt_ack', { elapsedMs })
      }
    })
    realtimeEventBridge.listen('error', ({ message, fatal }) => {
      if (fatal) chatStore.setRealtimeError(message)
      else chatStore.setRealtimeStatus('error')
      console.warn('[VoiceBridge] realtime voice error:', message)
    })
  }

  const stopLipSync = () => {
    if (!realtimeLipSyncForwardingActive) return
    const pet = window.petApi?.pet
    if (pet) pet.setRealtimeLipSync(0, false)
    realtimeLipSyncForwardingActive = false
  }

  return {
    onLlmControl,
    onAudioStarted,
    stopAudioPlaybackState,
    refreshPetControlContext,
    listenToConversation,
    listenToRealtimeEffects,
    stopLipSync,
    cancelSentenceEmotion: () => sentenceEmotionScheduler.cancel(),
  }
}
