import { readonly, ref } from 'vue'

// Playback only: this must not change TTS settings, request routing, or microphone state.
const muted = ref(false)
const outputs = new Set<HTMLAudioElement>()
export const playbackMuted = readonly(muted)

export function togglePlaybackMute(): void {
  muted.value = !muted.value
  for (const output of outputs) output.muted = muted.value
}

export function bindPlaybackMute(output: HTMLAudioElement): () => void {
  output.muted = muted.value
  outputs.add(output)
  return () => { outputs.delete(output) }
}
