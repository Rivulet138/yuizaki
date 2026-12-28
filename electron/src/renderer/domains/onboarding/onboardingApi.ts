import { CONTROL_ORIGIN, requestJson } from '@/api/clients/http-client'
import type { PetApi } from '@/../shared/pet-api'
import type { OnboardingReadinessSnapshot, OnboardingRepairActionId } from '@/../shared/onboarding-readiness'

const origin = `${CONTROL_ORIGIN}/api/onboarding`
const probeDeadline = 35_000
const startDeadline = 180_000
const post = (path: string, body: object, timeoutMs?: number) =>
  requestJson<OnboardingReadinessSnapshot>(`${origin}/${path}`, { method: 'POST', body: JSON.stringify(body), timeoutMs })

const repairDeadline = (id: OnboardingRepairActionId) =>
  id === 'backend.retry' ? startDeadline : id.startsWith('probe.retry:') ? probeDeadline : undefined

type OnboardingApi = NonNullable<PetApi['onboarding']>

const browserOnboardingApi: OnboardingApi = {
  snapshot: () => requestJson<OnboardingReadinessSnapshot>(`${origin}/snapshot`),
  startBackend: (request = {}) => post('backend/start', request, startDeadline),
  cancelBackend: () => post('backend/cancel', {}),
  cancelRun: (request) => post('cancel', request),
  reportDeviceProbe: (report) => post('device-probe', report),
  runProbe: (request = {}) => post('run', request, probeDeadline),
  retry: (request) => post('retry', request, probeDeadline),
  runRepair: (request) => post('repair', request, repairDeadline(request.actionId)),
}

export const getOnboardingApi = (): OnboardingApi => window.petApi?.onboarding ?? browserOnboardingApi
