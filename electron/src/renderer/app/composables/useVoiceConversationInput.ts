import { ElMessage } from 'element-plus'
import { audioCapture } from '@/audio/audio-capture'
import { realtimeVoiceSession } from '@/audio/realtime-voice'
import type { RealtimeVoiceScope, RealtimeVoiceStatus } from '@/audio/realtime-voice'
import { chatClient } from '@/api/client'
import { t } from '@/i18n'
import type { useChatStore } from '@/stores/chatStore'
import { getCompanionInterruptionEpoch, publishCompanionRuntimeEvent } from '../runtime/companionRuntime'

type CompleteRealtimeIdentity = Required<Pick<RealtimeVoiceScope, 'requestId' | 'turnId' | 'generationId' | 'interruptionEpoch'>>
export const hasCompleteRealtimeIdentity = (identity: Partial<Pick<RealtimeVoiceScope, 'requestId' | 'turnId' | 'generationId' | 'interruptionEpoch'>> | null | undefined): identity is CompleteRealtimeIdentity => Boolean(
  identity
  && typeof identity.requestId === 'string'
  && typeof identity.turnId === 'string'
  && typeof identity.generationId === 'string'
  && Number.isInteger(identity.interruptionEpoch),
)

export function useVoiceConversationInput(
  chatStore: ReturnType<typeof useChatStore>,
  isMounted: () => boolean,
  diagnostics: { ensureRun: () => Promise<void>; readonly runId: string | null },
) {
  const chatState = chatStore.state
  const audioCaptureState = audioCapture.getStatus()
  let activeVoiceTransport: 'pipeline' | 'realtime' | null = null
  let voiceRuntimeEpoch = getCompanionInterruptionEpoch()

  const interruptRealtimeVoice = () => {
    realtimeVoiceSession.interrupt()
  }

  const prewarmRealtimeVoice = async (microphonePermissionKnown = false) => {
    await diagnostics.ensureRun()
    if (!diagnostics.runId) return
    const sessionContext = {
      workspaceId: chatState.currentWorkspaceId,
      sessionId: chatState.currentSessionId,
      mcpEnabled: chatStore.chatOptions.mcp_enabled,
      webSearchEnabled: chatStore.chatOptions.web_search_enabled,
      voiceMode: chatStore.chatOptions.voice_mode,
      vadEagerness: chatStore.chatOptions.vad_eagerness,
      audioInputDeviceId: chatStore.chatOptions.audio_input_device_id,
      petControlContext: chatStore.getPetControlContext(),
    }
    if (
      chatStore.chatOptions.response_mode !== 'instant' ||
      chatStore.chatOptions.tts_enabled !== false ||
      realtimeVoiceSession.isConnectedFor(sessionContext) ||
      activeVoiceTransport !== null
    )
      return
    try {
      if (!microphonePermissionKnown) {
        if (!navigator.permissions?.query) return
        const permission = await navigator.permissions.query({
          name: 'microphone' as PermissionName,
        })
        if (permission.state !== 'granted') return
      }
      await realtimeVoiceSession.connect(sessionContext)
      if (!isMounted()) {
        realtimeVoiceSession.close()
        return
      }
      if (chatStore.chatOptions.voice_mode === 'continuous') {
        activeVoiceTransport = 'realtime'
        const identity = realtimeVoiceSession.getCurrentTurnIdentity()
        chatStore.setRealtimeRecording(true, hasCompleteRealtimeIdentity(identity) ? identity : undefined)
        if (chatStore.chatOptions.pet_link_enabled !== false) {
          void publishCompanionRuntimeEvent({ source: 'voice', activity: 'listening', interruptionEpoch: voiceRuntimeEpoch })
        }
      }
    } catch (error) {
      console.debug('[VoiceBridge] realtime voice prewarm skipped:', error)
    }
  }

  const stopMic = () => {
    if (activeVoiceTransport === 'realtime') {
      if (realtimeVoiceSession.isContinuousMode()) realtimeVoiceSession.stopContinuous()
      else realtimeVoiceSession.stopPushToTalk()
      activeVoiceTransport = null
      chatStore.setRealtimeRecording(false)
      return
    }
    if (activeVoiceTransport === 'pipeline' || audioCapture.getIsRecording().value) {
      audioCapture.stop()
      activeVoiceTransport = null
      void prewarmRealtimeVoice(true)
    }
  }

  const retryRealtimeVoice = async () => {
    if (!isMounted() || chatStore.chatOptions.response_mode !== 'instant') return
    if (chatStore.chatOptions.tts_enabled !== false) return
    if (audioCapture.getIsRecording().value || chatState.isTTSPlaying) return
    realtimeVoiceSession.close()
    activeVoiceTransport = null
    chatStore.setRealtimeStatus('connecting')
    await prewarmRealtimeVoice(true)
  }

  const startMic = async () => {
    if (audioCapture.getIsRecording().value || activeVoiceTransport !== null) return
    await diagnostics.ensureRun()
    const socketClient = chatClient.getSocketClient()

    if ((chatState.isGenerating || chatState.isTTSPlaying) && realtimeVoiceSession.getStatus() !== 'responding') {
      chatStore.interrupt()
    }
    voiceRuntimeEpoch = getCompanionInterruptionEpoch()

    if (
      chatStore.chatOptions.response_mode === 'instant' &&
      chatStore.chatOptions.tts_enabled === false &&
      realtimeVoiceSession.isConnectedFor({
        workspaceId: chatState.currentWorkspaceId,
        sessionId: chatState.currentSessionId,
        voiceMode: chatStore.chatOptions.voice_mode,
        audioInputDeviceId: chatStore.chatOptions.audio_input_device_id,
      })
    ) {
      try {
        await realtimeVoiceSession.startPushToTalk({
          workspaceId: chatState.currentWorkspaceId,
          sessionId: chatState.currentSessionId,
          interruptionEpoch: voiceRuntimeEpoch,
          mcpEnabled: chatStore.chatOptions.mcp_enabled,
          webSearchEnabled: chatStore.chatOptions.web_search_enabled,
          voiceMode: chatStore.chatOptions.voice_mode,
          vadEagerness: chatStore.chatOptions.vad_eagerness,
          audioInputDeviceId: chatStore.chatOptions.audio_input_device_id,
          petControlContext: chatStore.getPetControlContext(),
        })
        activeVoiceTransport = 'realtime'
        const identity = realtimeVoiceSession.getCurrentTurnIdentity()
        chatStore.setRealtimeRecording(true, hasCompleteRealtimeIdentity(identity) ? identity : undefined)
        if (chatStore.chatOptions.pet_link_enabled !== false) {
          void publishCompanionRuntimeEvent({
            source: 'voice',
            activity: 'listening',
            interruptionEpoch: voiceRuntimeEpoch,
          })
        }
        return
      } catch (error) {
        console.warn('[VoiceBridge] realtime voice unavailable, falling back:', error)
        ElMessage.warning(t('misc.instantVoiceFallback'))
      }
    } else if (chatStore.chatOptions.response_mode === 'instant') {
      console.info('[VoiceBridge] realtime voice is warming; using the local pipeline for this turn')
    }

    if (!socketClient.isConnected()) {
      ElMessage.warning(t('misc.realtimeChannelDisconnected'))
      return
    }
    try {
      await audioCapture.start({
        sessionId: chatState.currentSessionId,
        interruptionEpoch: voiceRuntimeEpoch,
        deviceId: chatStore.chatOptions.audio_input_device_id,
      })
      activeVoiceTransport = 'pipeline'
    } catch {
      ElMessage.error(audioCaptureState.error || t('misc.microphoneStartFailed'))
    }
  }

  const toggleMic = async () => {
    if (audioCapture.getIsRecording().value || activeVoiceTransport !== null) {
      stopMic()
      return
    }
    await startMic()
  }

  const onRealtimeStatus = ({ status }: { status: RealtimeVoiceStatus }) => {
    chatStore.setRealtimeStatus(status)
    if (status === 'recording') {
      const identity = realtimeVoiceSession.getCurrentTurnIdentity()
      chatStore.setRealtimeRecording(true, hasCompleteRealtimeIdentity(identity) ? identity : undefined)
      if (chatStore.chatOptions.pet_link_enabled !== false) {
        void publishCompanionRuntimeEvent({ source: 'voice', activity: 'listening', interruptionEpoch: voiceRuntimeEpoch })
      }
      return
    }
    if (status === 'responding') {
      chatState.isGenerating = true
      if (chatStore.chatOptions.pet_link_enabled !== false) {
        void publishCompanionRuntimeEvent({
          source: 'voice',
          activity: 'thinking',
          interruptionEpoch: voiceRuntimeEpoch,
        })
      }
      return
    }
    if (status === 'ready') {
      const continuousListening = realtimeVoiceSession.isContinuousMode() && realtimeVoiceSession.isMicrophoneActive()
      const identity = continuousListening ? realtimeVoiceSession.getCurrentTurnIdentity() : undefined
      chatStore.setRealtimeRecording(continuousListening && hasCompleteRealtimeIdentity(identity),
        hasCompleteRealtimeIdentity(identity) ? identity : undefined)
      chatState.isGenerating = false
      if (chatStore.chatOptions.pet_link_enabled !== false) {
        void publishCompanionRuntimeEvent({
          source: 'voice',
          activity: continuousListening ? 'listening' : 'idle',
          interruptionEpoch: voiceRuntimeEpoch,
        })
      }
      return
    }
    if (status === 'error' || status === 'closed') {
      if (activeVoiceTransport === 'realtime') activeVoiceTransport = null
      chatStore.setRealtimeRecording(false)
      chatStore.setRealtimePlayback(false)
      chatState.isGenerating = false
    }
  }

  const onSpeechStart = () => {
    if (chatStore.chatOptions.pet_link_enabled !== false) {
      void publishCompanionRuntimeEvent({ source: 'voice', activity: 'listening', interruptionEpoch: voiceRuntimeEpoch })
    }
  }

  return {
    startMic,
    stopMic,
    toggleMic,
    prewarmRealtimeVoice,
    interruptRealtimeVoice,
    retryRealtimeVoice,
    onRealtimeStatus,
    onSpeechStart,
    resetTransport: () => { activeVoiceTransport = null },
  }
}
