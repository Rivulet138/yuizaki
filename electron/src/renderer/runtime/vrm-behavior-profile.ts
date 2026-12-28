import type { AvatarBehavior } from '../../shared/avatar-command'
import type { PetCompanionIdleProfile } from '../../shared/pet-control'

export interface VrmBehaviorProfile {
  gazeAmplitude: number
  swayAmplitude: number
  breathAmplitude: number
  breathSpeed: number
  expressionWeight: number
  motionFadeMs: number
  motionLoop: boolean
}

export const clampUnit = (value: unknown, fallback: number): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : fallback
}

const normalizeVrmBehaviorProfile = (behavior: AvatarBehavior): VrmBehaviorProfile => {
  switch (behavior) {
    case 'listen':
      return { gazeAmplitude: 0.05, swayAmplitude: 0.028, breathAmplitude: 0.045, breathSpeed: 0.85, expressionWeight: 0.34, motionFadeMs: 180, motionLoop: true }
    case 'think':
      return { gazeAmplitude: 0.12, swayAmplitude: 0.035, breathAmplitude: 0.04, breathSpeed: 0.72, expressionWeight: 0.28, motionFadeMs: 220, motionLoop: true }
    case 'speak':
      return { gazeAmplitude: 0.04, swayAmplitude: 0.022, breathAmplitude: 0.045, breathSpeed: 0.92, expressionWeight: 0.3, motionFadeMs: 140, motionLoop: true }
    case 'backchannel':
      return { gazeAmplitude: 0.1, swayAmplitude: 0.05, breathAmplitude: 0.055, breathSpeed: 1.08, expressionWeight: 0.48, motionFadeMs: 120, motionLoop: false }
    case 'react':
      return { gazeAmplitude: 0.16, swayAmplitude: 0.085, breathAmplitude: 0.065, breathSpeed: 1.25, expressionWeight: 0.7, motionFadeMs: 100, motionLoop: false }
    case 'idle':
    default:
      return { gazeAmplitude: 0.025, swayAmplitude: 0.018, breathAmplitude: 0.04, breathSpeed: 0.7, expressionWeight: 0.22, motionFadeMs: 240, motionLoop: true }
  }
}

export const resolveVrmBehaviorProfile = (
  behavior: AvatarBehavior,
  companion: PetCompanionIdleProfile = {},
): VrmBehaviorProfile => {
  const profile = normalizeVrmBehaviorProfile(behavior)
  const energy = clampUnit(companion.energy, 0.5)
  const warmth = (clampUnit(companion.affinity, 0.5) + clampUnit(companion.trust, 0.5) + clampUnit(companion.intimacy, 0.5)) / 3
  const trend = companion.relationshipTrend === 'rising' ? 0.08 : companion.relationshipTrend === 'flat' ? -0.04 : 0
  const curious = companion.mood === 'curious' || companion.supportStyle === 'analytical'
  const cheerful = companion.mood === 'warm' || companion.supportStyle === 'cheerful'
  const fatigue = clampUnit(companion.fatigue, 0)
  const activity = Math.max(0.45, Math.min(1.2, 0.72 + energy * 0.42 + trend - fatigue * 0.32))
  const gazeBias = curious ? 0.05 : cheerful ? 0.015 : 0
  const expressionBias = cheerful ? 0.08 : curious ? 0.03 : 0
  return {
    gazeAmplitude: Math.max(0, Math.min(0.3, profile.gazeAmplitude * activity + gazeBias)),
    swayAmplitude: Math.max(0, Math.min(0.18, profile.swayAmplitude * activity + (cheerful ? 0.012 : 0))),
    breathAmplitude: Math.max(0, Math.min(0.14, profile.breathAmplitude * activity)),
    breathSpeed: Math.max(0.2, Math.min(2, profile.breathSpeed * activity)),
    expressionWeight: Math.max(0, Math.min(1, profile.expressionWeight * (0.75 + warmth * 0.35) + expressionBias)),
    motionFadeMs: profile.motionFadeMs,
    motionLoop: profile.motionLoop,
  }
}

