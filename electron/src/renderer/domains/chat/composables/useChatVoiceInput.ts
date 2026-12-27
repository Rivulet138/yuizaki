import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { enumerateAudioInputDevices, type AudioInputDevice } from '@/audio/audio-capture'
import { settingsClient } from '@/api/client'
import { useI18n } from '@/i18n'

type VoiceInputOptions = {
  startMic: () => Promise<void>
  stopMic: () => void
}

export function useChatVoiceInput({ startMic, stopMic }: VoiceInputOptions) {
  const { t } = useI18n()
  const audioInputDevices = ref<AudioInputDevice[]>([])
  const audioDevicesLoading = ref(false)
  let warmupTimer: number | null = null
  const voiceMode = ref<'tap' | 'hold'>('tap')
  const isHoldActive = ref(false)
  const holdStartPending = ref(false)
  const voiceModeOptions = computed(() => [
    { label: t('chat.voiceMode.tap'), value: 'tap' as const },
    { label: t('chat.voiceMode.hold'), value: 'hold' as const },
  ])

  const refreshAudioInputDevices = async () => {
    if (audioDevicesLoading.value) return
    audioDevicesLoading.value = true
    try {
      audioInputDevices.value = await enumerateAudioInputDevices()
    } catch {
      audioInputDevices.value = []
    } finally {
      audioDevicesLoading.value = false
    }
  }

  const beginHoldToTalk = async () => {
    if (voiceMode.value !== 'hold' || isHoldActive.value || holdStartPending.value) return
    isHoldActive.value = true
    holdStartPending.value = true
    try {
      await startMic()
    } finally {
      holdStartPending.value = false
    }
  }

  const endHoldToTalk = () => {
    if (!isHoldActive.value) return
    isHoldActive.value = false
    stopMic()
  }

  const handleHoldPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    ;(event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId)
    void beginHoldToTalk()
  }

  const handleHoldPointerUp = (event: PointerEvent) => {
    ;(event.currentTarget as HTMLElement | null)?.releasePointerCapture?.(event.pointerId)
    endHoldToTalk()
  }

  watch(voiceMode, (mode) => {
    if (mode === 'tap' && isHoldActive.value) endHoldToTalk()
  })

  const handleBrowserInputAction = (event: Event): void => {
    const action = (event as CustomEvent<{ action?: string }>).detail?.action
    if (action === 'startVoice') void startMic()
    if (action === 'stopVoice') stopMic()
  }

  onMounted(() => {
    window.addEventListener('yuizaki:input-action', handleBrowserInputAction)
    const warmupTts = () => {
      void settingsClient.warmupTts().catch(() => undefined)
    }
    warmupTimer = window.setTimeout(warmupTts, 4000)
  })

  onUnmounted(() => {
    window.removeEventListener('yuizaki:input-action', handleBrowserInputAction)
    if (warmupTimer !== null) {
      window.clearTimeout(warmupTimer)
      warmupTimer = null
    }
  })

  return {
    voiceMode,
    voiceModeOptions,
    isHoldActive,
    beginHoldToTalk,
    endHoldToTalk,
    handleHoldPointerDown,
    handleHoldPointerUp,
    audioInputDevices,
    audioDevicesLoading,
    refreshAudioInputDevices,
  }
}
