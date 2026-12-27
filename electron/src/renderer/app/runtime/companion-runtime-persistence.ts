import type { CompanionEventGateState } from '@/../shared/companion-event'

const JOB_EVENT_GATE_STORAGE_PREFIX = 'yuizaki:companion-event-gate:v1:'

interface EventGateStateExporter {
  exportState: () => CompanionEventGateState
}

interface PersistenceDependencies {
  loadJobEventGateState?: () => unknown
  saveJobEventGateState?: (state: CompanionEventGateState) => void
}

export const createCompanionRuntimePersistence = (options: {
  getDependencies: () => PersistenceDependencies
}) => {
  const workspaceStorageKey = (workspaceId: string | undefined) => workspaceId === undefined
    ? null
    : `${JOB_EVENT_GATE_STORAGE_PREFIX}${encodeURIComponent(workspaceId)}`

  const loadJobEventGateState = (workspaceId: string | undefined) => {
    const dependencies = options.getDependencies()
    if (dependencies.loadJobEventGateState) return dependencies.loadJobEventGateState()
    const storageKey = workspaceStorageKey(workspaceId)
    if (!storageKey || typeof window === 'undefined') return undefined
    try {
      const stored = window.localStorage.getItem(storageKey)
      return stored ? JSON.parse(stored) : undefined
    } catch {
      return undefined
    }
  }

  const readDurableInterruptionEpoch = (value: unknown): number => {
    if (!value || typeof value !== 'object') return 0
    const durable = value as { interruptionEpoch?: unknown; jobs?: unknown }
    if (Number.isInteger(durable.interruptionEpoch) && Number(durable.interruptionEpoch) >= 0) {
      return Number(durable.interruptionEpoch)
    }
    if (!Array.isArray(durable.jobs)) return 0
    return durable.jobs.reduce<number>((latest, job) => {
      if (!job || typeof job !== 'object') return latest
      const epoch = (job as { interruptionEpoch?: unknown }).interruptionEpoch
      return Number.isInteger(epoch) && Number(epoch) >= 0 ? Math.max(latest, Number(epoch)) : latest
    }, 0)
  }

  const persistJobEventState = (
    workspaceId: string | undefined,
    gate: EventGateStateExporter,
    interruptionEpoch: number,
  ): boolean => {
    try {
      const snapshot: CompanionEventGateState & { interruptionEpoch: number } = {
        ...gate.exportState(),
        interruptionEpoch,
      }
      const dependencies = options.getDependencies()
      if (dependencies.saveJobEventGateState) dependencies.saveJobEventGateState(snapshot)
      else {
        const storageKey = workspaceStorageKey(workspaceId)
        if (storageKey && typeof window !== 'undefined') {
          window.localStorage.setItem(storageKey, JSON.stringify(snapshot))
        }
      }
      return true
    } catch {
      return false
    }
  }

  return {
    loadJobEventGateState,
    readDurableInterruptionEpoch,
    persistJobEventState,
  }
}
