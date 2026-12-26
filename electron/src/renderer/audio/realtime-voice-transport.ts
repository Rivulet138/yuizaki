const ICE_GATHER_TIMEOUT_MS = 2_000

export const readString = (value: unknown): string => typeof value === 'string' ? value : ''

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const responseErrorMessage = async (response: Response): Promise<string> => {
  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    const payload = await response.json().catch(() => null) as { error?: { message?: unknown } } | null
    const message = readString(payload?.error?.message)
    if (message) return message
  }
  return (await response.text().catch(() => '')).trim() || `Realtime call failed with HTTP ${response.status}`
}

export const waitForIceGathering = (peer: RTCPeerConnection): Promise<void> => {
  if (peer.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timeoutId)
      peer.removeEventListener('icegatheringstatechange', onStateChange)
      resolve()
    }
    const onStateChange = () => {
      if (peer.iceGatheringState === 'complete') finish()
    }
    const timeoutId = window.setTimeout(finish, ICE_GATHER_TIMEOUT_MS)
    peer.addEventListener('icegatheringstatechange', onStateChange)
  })
}

