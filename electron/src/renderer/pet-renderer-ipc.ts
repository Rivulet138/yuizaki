import {
  type PetCompanionIdleProfile,
  type PetControlConfigPatch,
  type PetExpressionMixPayload,
  type PetLipSyncLevelPayload,
  type PetLipSyncVisemePayload,
  type PetResolvedEmotionTrigger,
} from "../shared/pet-control";
import type { Live2DBehaviorState } from "./runtime/live2d-behavior-controller";

export interface PetRendererIpcBindingContext {
  setInteractMode(enabled: boolean): void;
  isDraggingWindow(): boolean;
  finishWindowDrag(): void;
  syncMouseCaptureFromLastPoint(reason: string, immediate?: boolean): void;
  applyConfig(patch: PetControlConfigPatch): void;
  requestState(): void;
  requestAvatarCapabilities(): void;
  avatarCommand(data: unknown): void;
  setExpression(name: string): void;
  setExpressionMix(payload: PetExpressionMixPayload): void;
  setBehaviorState(state: Live2DBehaviorState, durationMs: number): void;
  setCompanionIdleProfile(profile: PetCompanionIdleProfile): void;
  startLipSync(audioUrl: string, requestId?: string): void;
  stopLipSync(interrupted: boolean): void;
  setExternalLipSync(payload: PetLipSyncLevelPayload): void;
  setExternalViseme(payload: PetLipSyncVisemePayload): void;
  triggerEmotion(payload: PetResolvedEmotionTrigger): void;
  playMotion(group: string, index: number): void;
}

export interface PetRendererIpcActions {
  interactToggle(enabled: unknown): void;
  applyConfig(patch: PetControlConfigPatch): void;
  requestState(): void;
  requestAvatarCapabilities(): void;
  avatarCommand(data: unknown): void;
  setExpression(name: string): void;
  setExpressionMix(payload: PetExpressionMixPayload): void;
  setBehaviorState(state: Live2DBehaviorState, durationMs: number): void;
  setCompanionIdleProfile(profile: PetCompanionIdleProfile): void;
  startLipSync(audioUrl: string, requestId?: string): void;
  stopLipSync(interrupted: boolean): void;
  setExternalLipSync(payload: PetLipSyncLevelPayload): void;
  setExternalViseme(payload: PetLipSyncVisemePayload): void;
  triggerEmotion(payload: PetResolvedEmotionTrigger): void;
  playMotion(group: string, index: number): void;
}

const PET_BEHAVIOR_STATES = new Set<Live2DBehaviorState>([
  "idle",
  "thinking",
  "speaking",
  "reacting",
  "sleepy",
  "waiting",
  "curious",
  "focused",
  "interrupted",
]);

const isLive2DBehaviorState = (value: unknown): value is Live2DBehaviorState =>
  typeof value === "string" && PET_BEHAVIOR_STATES.has(value as Live2DBehaviorState);

export const registerPetRendererIpcListeners = (actions: PetRendererIpcActions): void => {
  window.live2dApi?.on("pet:interact-toggle", actions.interactToggle);
  window.live2dApi?.on("pet:apply-config", (data: unknown) =>
    actions.applyConfig((data as PetControlConfigPatch) ?? {}),
  );
  window.live2dApi?.on("pet:request-state", actions.requestState);
  window.live2dApi?.on("pet:request-avatar-capabilities", actions.requestAvatarCapabilities);
  window.live2dApi?.on("pet:avatar-command", actions.avatarCommand);
  window.live2dApi?.on("pet:trigger-expression", (data: unknown) => {
    const payload = data as { name?: string };
    if (payload?.name) actions.setExpression(payload.name);
  });
  window.live2dApi?.on("pet:trigger-expression-mix", (data: unknown) => {
    const payload = data as PetExpressionMixPayload | undefined;
    if (payload?.expressions?.length || payload?.parameterOverrides?.length || payload?.motion) {
      actions.setExpressionMix(payload);
    }
  });
  window.live2dApi?.on("pet:behavior-state", (data: unknown) => {
    const payload = data as { state?: Live2DBehaviorState; durationMs?: number } | undefined;
    if (isLive2DBehaviorState(payload?.state)) {
      actions.setBehaviorState(payload.state, payload.durationMs ?? 0);
    }
  });
  window.live2dApi?.on("pet:companion-idle-profile", (data: unknown) =>
    actions.setCompanionIdleProfile((data as PetCompanionIdleProfile | undefined) ?? {}),
  );
  window.live2dApi?.on("pet:lipsync-start", (data: unknown) => {
    const payload = data as { audioUrl?: string; requestId?: string } | undefined;
    if (payload?.audioUrl) actions.startLipSync(payload.audioUrl, payload.requestId);
  });
  window.live2dApi?.on("pet:lipsync-stop", (data: unknown) => {
    const payload = data as { interrupted?: boolean } | undefined;
    actions.stopLipSync(payload?.interrupted === true);
  });
  window.live2dApi?.on("pet:lipsync-level", (data: unknown) => {
    const payload = data as PetLipSyncLevelPayload | undefined;
    if (payload && (payload.source === "realtime" || payload.source === "tts-pcm")) {
      actions.setExternalLipSync(payload);
    }
  });
  window.live2dApi?.on("pet:lipsync-viseme", (data: unknown) => {
    const payload = data as PetLipSyncVisemePayload | undefined;
    if (payload?.source === "tts-pcm") actions.setExternalViseme(payload);
  });
  window.live2dApi?.on("pet:trigger-emotion", (data: unknown) => {
    const payload = data as PetResolvedEmotionTrigger | undefined;
    if (payload?.id) actions.triggerEmotion(payload);
  });
  window.live2dApi?.on("pet:trigger-animation", (data: unknown) => {
    const payload = data as { name?: string; group?: string; index?: number };
    const motionGroup = payload?.group ?? payload?.name;
    if (motionGroup) actions.playMotion(motionGroup, payload?.index ?? 0);
  });
};

export const bindPetRendererIpcListeners = (
  context: PetRendererIpcBindingContext,
): void => {
  registerPetRendererIpcListeners({
    interactToggle: (enabled) => {
      const nextInteractMode = Boolean(enabled);
      context.setInteractMode(nextInteractMode);
      if (!nextInteractMode && context.isDraggingWindow()) {
        context.finishWindowDrag();
      }
      context.syncMouseCaptureFromLastPoint("interact-toggle", true);
    },
    applyConfig: context.applyConfig,
    requestState: context.requestState,
    requestAvatarCapabilities: context.requestAvatarCapabilities,
    avatarCommand: context.avatarCommand,
    setExpression: context.setExpression,
    setExpressionMix: context.setExpressionMix,
    setBehaviorState: context.setBehaviorState,
    setCompanionIdleProfile: context.setCompanionIdleProfile,
    startLipSync: context.startLipSync,
    stopLipSync: context.stopLipSync,
    setExternalLipSync: context.setExternalLipSync,
    setExternalViseme: context.setExternalViseme,
    triggerEmotion: context.triggerEmotion,
    playMotion: context.playMotion,
  });
};
