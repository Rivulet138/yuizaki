import { onMounted, onUnmounted, watch } from 'vue'
import { audioCapture } from '@/audio/audio-capture'
import { realtimeVoiceSession } from '@/audio/realtime-voice'
import { useChatStore } from '@/stores/chatStore'
import { chatClient, shortcutClient } from '@/api/client'
import { getCompanionInterruptionEpoch, publishCompanionRuntimeEvent } from '../runtime/companionRuntime'
import { VoiceEventBridge } from '../runtime/voiceEventBridge'
import { matchesRealtimeVoiceScope } from '../runtime/realtimeVoiceEventBridge'
import { useVoiceConversationDiagnostics } from './useVoiceConversationDiagnostics'
import { useVoiceConversationInput } from './useVoiceConversationInput'
import { useVoiceConversationOutput } from './useVoiceConversationOutput'

export function useVoiceConversationBridge() {
  const chatStore = useChatStore()
  const chatState = chatStore.state
  let mounted = false

  const isCurrentRealtimeScope = (scope: { workspaceId: string; sessionId: string; interruptionEpoch: number }) =>
    matchesRealtimeVoiceScope(scope, {
      workspaceId: chatState.currentWorkspaceId,
      sessionId: chatState.currentSessionId,
      interruptionEpoch: getCompanionInterruptionEpoch(),
    })

  const isMounted = () => mounted
  const diagnostics = useVoiceConversationDiagnostics(isMounted, isCurrentRealtimeScope)
  const input = useVoiceConversationInput(chatStore, isMounted, diagnostics)
  const output = useVoiceConversationOutput(chatStore, diagnostics, isCurrentRealtimeScope)

  const voiceEventBridge = new VoiceEventBridge({
    onLlmControl: output.onLlmControl,
    onAudioStarted: output.onAudioStarted,
    onAudioEnded: output.stopAudioPlaybackState,
    onTtsStop: output.stopAudioPlaybackState,
    onRealtimeInterrupt: input.interruptRealtimeVoice,
    onRealtimeReconnect: input.retryRealtimeVoice,
    onStartMic: input.startMic,
    onStopMic: input.stopMic,
    onToggleMic: input.toggleMic,
  })

  onMounted(() => {
    mounted = true
    const socketClient = chatClient.getSocketClient()
    output.listenToConversation(socketClient, input.onRealtimeStatus, input.onSpeechStart)
    watch(
      () => [chatState.currentWorkspaceId, chatState.currentSessionId] as const,
      ([workspaceId, sessionId], [previousWorkspaceId, previousSessionId]) => {
        if (workspaceId === previousWorkspaceId && sessionId === previousSessionId) return
        const wasConnectedForCurrentContext = realtimeVoiceSession.isConnectedFor({
          workspaceId,
          sessionId,
          audioInputDeviceId: chatStore.chatOptions.audio_input_device_id,
        })
        if (!wasConnectedForCurrentContext) realtimeVoiceSession.close()
        input.resetTransport()
        chatStore.setRealtimeRecording(false)
        chatStore.setRealtimePlayback(false)
        void publishCompanionRuntimeEvent({ source: 'voice', activity: 'idle' })
        void diagnostics.rotateRun().then(() => {
          if (chatStore.chatOptions.response_mode === 'instant' && chatStore.chatOptions.tts_enabled === false) void input.prewarmRealtimeVoice()
        })
      },
    )
    watch(
      () => [chatStore.chatOptions.response_mode, chatStore.chatOptions.voice_mode, chatStore.chatOptions.vad_eagerness, chatStore.chatOptions.audio_input_device_id, chatStore.chatOptions.tts_enabled] as const,
      ([responseMode, voiceMode, vadEagerness, audioInputDeviceId], [previousResponseMode, previousVoiceMode, previousVadEagerness, previousAudioInputDeviceId, previousTtsEnabled]) => {
        if (responseMode === previousResponseMode && voiceMode === previousVoiceMode && vadEagerness === previousVadEagerness && audioInputDeviceId === previousAudioInputDeviceId && chatStore.chatOptions.tts_enabled === previousTtsEnabled) return
        if (realtimeVoiceSession.isConnected()) realtimeVoiceSession.close()
        input.resetTransport()
        chatStore.setRealtimeRecording(false)
        chatStore.setRealtimePlayback(false)
        void publishCompanionRuntimeEvent({ source: 'voice', activity: 'idle' })
        void diagnostics.rotateRun().then(() => {
          if (responseMode === 'instant' && chatStore.chatOptions.tts_enabled === false) void input.prewarmRealtimeVoice()
        })
      },
    )
    output.listenToRealtimeEffects(socketClient)
    void diagnostics.ensureRun().then(() => {
      if (chatStore.chatOptions.response_mode === 'instant' && chatStore.chatOptions.tts_enabled === false) void input.prewarmRealtimeVoice()
    })
    voiceEventBridge.attach(window, shortcutClient)

    void output.refreshPetControlContext()
  })

  onUnmounted(() => {
    mounted = false
    if (audioCapture.getIsRecording().value) {
      audioCapture.stop()
    }
    realtimeVoiceSession.close()
    diagnostics.clearRun()
    output.stopLipSync()
    diagnostics.realtimeEventBridge.detach()
    voiceEventBridge.detach()
    output.cancelSentenceEmotion()
  })

  return {
    startMic: input.startMic,
    stopMic: input.stopMic,
    toggleMic: input.toggleMic,
  }
}
