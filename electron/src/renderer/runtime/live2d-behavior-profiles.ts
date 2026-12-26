export type Live2DBehaviorState =
  | 'idle'
  | 'thinking'
  | 'speaking'
  | 'reacting'
  | 'sleepy'
  | 'waiting'
  | 'curious'
  | 'focused'
  | 'interrupted'

export interface AffectState {
  arousal: number
  focus: number
  valence: number
}

export interface BehaviorProfile {
  breathSpeed: number
  breathAmplitude: number
  swayAmplitude: number
  gazeAmplitude: number
  blinkIntervalMs: number
}

export interface EmotionCurveProfile {
  riseMs: number
  holdMs: number
  decayMs: number
}

export const BEHAVIOR_PROFILES: Record<Live2DBehaviorState, BehaviorProfile> = {
  idle: {
    breathSpeed: 0.32,
    breathAmplitude: 0.42,
    swayAmplitude: 0.9,
    gazeAmplitude: 0.42,
    blinkIntervalMs: 4600,
  },
  thinking: {
    breathSpeed: 0.42,
    breathAmplitude: 0.36,
    swayAmplitude: 1.15,
    gazeAmplitude: 0.64,
    blinkIntervalMs: 3300,
  },
  speaking: {
    breathSpeed: 0.38,
    breathAmplitude: 0.32,
    swayAmplitude: 0.72,
    gazeAmplitude: 0.3,
    blinkIntervalMs: 5200,
  },
  reacting: {
    breathSpeed: 0.55,
    breathAmplitude: 0.48,
    swayAmplitude: 1.5,
    gazeAmplitude: 0.72,
    blinkIntervalMs: 2800,
  },
  sleepy: {
    breathSpeed: 0.24,
    breathAmplitude: 0.32,
    swayAmplitude: 0.46,
    gazeAmplitude: 0.22,
    blinkIntervalMs: 2400,
  },
  waiting: {
    breathSpeed: 0.3,
    breathAmplitude: 0.38,
    swayAmplitude: 0.68,
    gazeAmplitude: 0.5,
    blinkIntervalMs: 4200,
  },
  curious: {
    breathSpeed: 0.46,
    breathAmplitude: 0.4,
    swayAmplitude: 1.25,
    gazeAmplitude: 0.85,
    blinkIntervalMs: 3000,
  },
  focused: {
    breathSpeed: 0.34,
    breathAmplitude: 0.28,
    swayAmplitude: 0.55,
    gazeAmplitude: 0.38,
    blinkIntervalMs: 5600,
  },
  interrupted: {
    breathSpeed: 0.58,
    breathAmplitude: 0.36,
    swayAmplitude: 0.95,
    gazeAmplitude: 0.72,
    blinkIntervalMs: 2200,
  },
}

export const STATE_PRIORITY: Record<Exclude<Live2DBehaviorState, 'idle'>, number> = {
  sleepy: 4,
  waiting: 6,
  curious: 12,
  focused: 14,
  thinking: 20,
  reacting: 20,
  interrupted: 25,
  speaking: 30,
}

export const STATE_AFFECT_IMPULSES: Record<Exclude<Live2DBehaviorState, 'idle'>, AffectState> = {
  sleepy: {
    arousal: -0.22,
    focus: -0.08,
    valence: -0.02,
  },
  waiting: {
    arousal: -0.06,
    focus: 0.18,
    valence: 0.02,
  },
  thinking: {
    arousal: 0.18,
    focus: 0.52,
    valence: -0.04,
  },
  curious: {
    arousal: 0.26,
    focus: 0.44,
    valence: 0.1,
  },
  focused: {
    arousal: 0.08,
    focus: 0.62,
    valence: 0.04,
  },
  speaking: {
    arousal: 0.34,
    focus: 0.22,
    valence: 0.16,
  },
  reacting: {
    arousal: 0.62,
    focus: 0.28,
    valence: 0.22,
  },
  interrupted: {
    arousal: 0.46,
    focus: 0.5,
    valence: -0.12,
  },
}

export const STATE_EMOTION_CURVES: Record<Exclude<Live2DBehaviorState, 'idle'>, EmotionCurveProfile> = {
  sleepy: {
    riseMs: 700,
    holdMs: 1800,
    decayMs: 2400,
  },
  waiting: {
    riseMs: 620,
    holdMs: 1400,
    decayMs: 1800,
  },
  thinking: {
    riseMs: 900,
    holdMs: 1200,
    decayMs: 2100,
  },
  curious: {
    riseMs: 420,
    holdMs: 950,
    decayMs: 1400,
  },
  focused: {
    riseMs: 640,
    holdMs: 1800,
    decayMs: 2200,
  },
  speaking: {
    riseMs: 520,
    holdMs: 1200,
    decayMs: 1500,
  },
  reacting: {
    riseMs: 360,
    holdMs: 760,
    decayMs: 1600,
  },
  interrupted: {
    riseMs: 260,
    holdMs: 640,
    decayMs: 1300,
  },
}

