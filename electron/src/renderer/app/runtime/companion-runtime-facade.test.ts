import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  compareCompanionActivity,
  getCompanionInterruptionEpoch,
  installCompanionRuntimeController,
  nextCompanionRuntimeSequence,
  publishCompanionInterrupt,
  publishCompanionJobEvent,
  publishCompanionRuntimeEvent,
} from './companion-runtime-facade'

describe('companion runtime facade', () => {
  beforeEach(() => {
    installCompanionRuntimeController({
      state: { interruptionEpoch: 4 },
      publish: vi.fn(async () => true),
      publishJob: vi.fn(async () => true),
      interrupt: vi.fn(async () => true),
    } as any)
  })

  it('allocates source-local sequences and forwards runtime events', async () => {
    expect(nextCompanionRuntimeSequence('voice')).toBe(1)
    expect(nextCompanionRuntimeSequence('voice')).toBe(2)
    await expect(publishCompanionRuntimeEvent({ source: 'voice', activity: 'speaking' })).resolves.toBe(true)
    expect(compareCompanionActivity('speaking', 'thinking')).toBeGreaterThan(0)
  })

  it('forwards job and interrupt events through the installed controller', async () => {
    await expect(publishCompanionJobEvent({} as any, { workspaceId: 'workspace' })).resolves.toBe(true)
    await expect(publishCompanionInterrupt('builtin')).resolves.toBe(true)
    expect(getCompanionInterruptionEpoch()).toBe(4)
  })
})
