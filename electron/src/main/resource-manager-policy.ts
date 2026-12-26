import type {
  ResourceDownloadProgress,
  ResourceFailureCode,
  ResourceProgressPhase,
} from '../shared/resource-manager'

const RESOURCE_PROGRESS_PREFIX = 'YUIZAKI_RESOURCE_PROGRESS '
const RESOURCE_PROGRESS_PHASES = new Set<ResourceProgressPhase>([
  'preparing',
  'downloading',
  'verifying',
  'extracting',
  'installing',
  'cancelling',
])


export const parseResourceProgressLine = (line: string): Partial<ResourceDownloadProgress> | null => {
  if (!line.startsWith(RESOURCE_PROGRESS_PREFIX)) return null
  try {
    const payload = JSON.parse(line.slice(RESOURCE_PROGRESS_PREFIX.length)) as Record<string, unknown>
    if (!RESOURCE_PROGRESS_PHASES.has(payload['phase'] as ResourceProgressPhase)) return null
    const bytesDownloaded = Number.isFinite(Number(payload['bytesDownloaded']))
      ? Math.max(0, Number(payload['bytesDownloaded']))
      : null
    const bytesTotal = Number.isFinite(Number(payload['bytesTotal'])) && Number(payload['bytesTotal']) >= 0
      ? Number(payload['bytesTotal'])
      : null
    return {
      phase: payload['phase'] as ResourceProgressPhase,
      message: String(payload['message'] || ''),
      bytesDownloaded,
      bytesTotal,
    }
  } catch {
    return null
  }
}


export type ProcessTreeTerminationPlan =
  | { kind: 'windows'; command: 'taskkill'; args: string[] }
  | { kind: 'posix'; processGroupId: number }

export const buildProcessTreeTerminationPlan = (
  platform: NodeJS.Platform,
  pid: number,
): ProcessTreeTerminationPlan => platform === 'win32'
  ? { kind: 'windows', command: 'taskkill', args: ['/pid', String(pid), '/T', '/F'] }
  : { kind: 'posix', processGroupId: -pid }


export type ResourceFailure = {
  errorCode: ResourceFailureCode
  retryable: boolean
  message: string
}

export const classifyResourceFailure = (output: string, cancelled = false): ResourceFailure => {
  if (cancelled) return { errorCode: 'cancelled', retryable: true, message: 'Resource download cancelled' }
  const text = output.toLowerCase()
  if (/no space left|enospc|disk (?:is )?full|insufficient disk space/.test(text)) {
    return { errorCode: 'disk_full', retryable: false, message: 'Insufficient disk space' }
  }
  if (/sha-?256|checksum|integrity|digest mismatch|hash mismatch/.test(text)) {
    return { errorCode: 'integrity_failed', retryable: true, message: 'Resource integrity verification failed' }
  }
  if (/\b(?:401|403)\b|unauthori[sz]ed|forbidden|gated repo|authentication required|invalid token/.test(text)) {
    return { errorCode: 'authentication_required', retryable: false, message: 'Resource access denied' }
  }
  if (/timed? out|timeout|readtimeout|connecttimeout/.test(text)) {
    return { errorCode: 'network_timeout', retryable: true, message: 'Resource download timed out' }
  }
  if (/getaddrinfo|name resolution|temporary failure in name resolution|network is unreachable|connection (?:refused|reset|aborted)|failed to establish a new connection/.test(text)) {
    return { errorCode: 'network_unreachable', retryable: true, message: 'Resource network unavailable' }
  }
  if (/modulenotfounderror|no module named|could not find a version that satisfies|resolutionimpossible|failed building wheel/.test(text)) {
    return { errorCode: 'dependency_failed', retryable: false, message: 'Resource dependency installation failed' }
  }
  return { errorCode: 'unknown', retryable: false, message: 'Resource preparation failed' }
}

