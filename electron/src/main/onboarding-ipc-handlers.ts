import { ipcMain } from 'electron'
import { assertTrustedIpcSender } from './trusted-renderer-url'
import type { IpcContext } from './ipc-handlers'
import {
  isOnboardingProbeId,
  isOnboardingRepairActionId,
  isOnboardingDeviceProbeReport,
  type OnboardingProbeRequest,
  type OnboardingRetryRequest,
} from '../shared/onboarding-readiness'

type OnboardingIpcContext = Pick<IpcContext, 'onboardingCoordinator'>

const isExactRecord = (value: unknown, allowed: readonly string[]): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value as Record<string, unknown>).every((key) => allowed.includes(key))

const parseOnboardingProbeRequest = (value: unknown): OnboardingProbeRequest => {
  if (value === undefined) return {}
  if (!isExactRecord(value, ['probeIds'])) throw new Error('Invalid onboarding probe request')
  const probeIds = value['probeIds']
  if (probeIds === undefined) return {}
  if (!Array.isArray(probeIds) || probeIds.length > 12 || !probeIds.every(isOnboardingProbeId)) {
    throw new Error('Invalid onboarding probe IDs')
  }
  return { probeIds: [...new Set(probeIds)] }
}

export function registerOnboardingHandlers(ctx: OnboardingIpcContext): void {
  ipcMain.handle('onboarding:snapshot', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length) throw new Error('snapshot does not accept arguments')
    return ctx.onboardingCoordinator.snapshot()
  })
  ipcMain.handle('onboarding:start-backend', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    const request = args.length ? args[0] : {}
    if (args.length > 1 || !isExactRecord(request, ['checkTextReadiness'])) throw new Error('Invalid backend start request')
    const checkTextReadiness = request['checkTextReadiness']
    if (checkTextReadiness !== undefined && typeof checkTextReadiness !== 'boolean') throw new Error('Invalid text readiness flag')
    return ctx.onboardingCoordinator.startBackend(checkTextReadiness === undefined ? {} : { checkTextReadiness })
  })
  ipcMain.handle('onboarding:cancel-backend', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length) throw new Error('cancelBackend does not accept arguments')
    return ctx.onboardingCoordinator.cancelBackend()
  })
  ipcMain.handle('onboarding:cancel-run', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length !== 1 || !isExactRecord(args[0], ['runId']) || typeof args[0]['runId'] !== 'string' || !args[0]['runId']) {
      throw new Error('Invalid onboarding cancel request')
    }
    return ctx.onboardingCoordinator.cancelRun({ runId: args[0]['runId'] })
  })
  ipcMain.handle('onboarding:report-device-probe', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length !== 1 || !isOnboardingDeviceProbeReport(args[0])) throw new Error('Invalid onboarding device report')
    return ctx.onboardingCoordinator.reportDeviceProbe(args[0])
  })
  ipcMain.handle('onboarding:run-probe', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length > 1) throw new Error('runProbe accepts at most one argument')
    return ctx.onboardingCoordinator.runProbe(parseOnboardingProbeRequest(args[0]))
  })
  ipcMain.handle('onboarding:retry', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length !== 1) throw new Error('retry requires one argument')
    const payload = args[0]
    if (!isExactRecord(payload, ['runId', 'probeIds']) || typeof payload['runId'] !== 'string' || !payload['runId']) {
      throw new Error('Invalid onboarding retry request')
    }
    const probes = parseOnboardingProbeRequest({ ...(payload['probeIds'] === undefined ? {} : { probeIds: payload['probeIds'] }) })
    const request: OnboardingRetryRequest = { runId: payload['runId'], ...probes }
    return ctx.onboardingCoordinator.retry(request)
  })
  ipcMain.handle('onboarding:run-repair', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length !== 1) throw new Error('runRepair requires one argument')
    const payload = args[0]
    if (!isExactRecord(payload, ['actionId']) || !isOnboardingRepairActionId(payload['actionId'])) {
      throw new Error('Unknown onboarding repair action')
    }
    return ctx.onboardingCoordinator.runRepair(payload['actionId'])
  })
}
