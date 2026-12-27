import {
  normalizePetLipSyncProfile,
  type AvatarManifest,
  type PetControlConfigPatch,
  type PetEmotionPreset,
  type PetLipSyncProfile,
  type PetPlacement,
} from "../shared/pet-control";

export interface PetRendererConfigState {
  modelType: "live2d" | "vrm";
  modelId: string | null;
  modelPath: string;
  modelManifest: AvatarManifest | null;
  emotionPresets: PetEmotionPreset[];
  animationPaths: string[];
  scale: number;
  positionX: number | null;
  positionY: number | null;
  placement: PetPlacement;
  clickThrough: boolean;
  locked: boolean;
  lipSyncProfile: PetLipSyncProfile;
}

export interface PetRendererConfigDeps {
  getConfig: () => PetRendererConfigState;
  setInteractMode: (enabled: boolean) => void;
  resolveModelPath: (modelPath: string) => string;
  clampScale: (scale: number) => number;
  clearAvatarCapabilities: () => void;
  finishWindowDrag: () => void;
  requestMousePassthrough: (
    ignore: boolean,
    reason: string,
    immediate?: boolean,
    force?: boolean,
  ) => void;
  loadModel: (modelPath: string) => void;
  applyLive2DConfig: (config: {
    modelManifest: AvatarManifest | null;
    emotionPresets: PetEmotionPreset[];
    lipSyncProfile: PetLipSyncProfile;
  }) => void;
  applyVrmConfig: (config: { lipSyncProfile: PetLipSyncProfile }) => void;
  publishAvatarCapabilities: () => void;
  applyModelTransform: () => void;
  reportState: (force?: boolean) => void;
}

const isPetPlacement = (value: unknown): value is PetPlacement =>
  value === "bottom-right" ||
  value === "bottom-left" ||
  value === "top-right" ||
  value === "top-left" ||
  value === "center" ||
  value === "free";

const normalizeEmotionPresets = (value: unknown): PetEmotionPreset[] => {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (preset): preset is PetEmotionPreset =>
      Boolean(preset) &&
      typeof preset.id === "string" &&
      Array.isArray(preset.expressions) &&
      Array.isArray(preset.motions),
  );
};

const normalizeAnimationPaths = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value
    .filter((animationPath): animationPath is string => typeof animationPath === "string")
    .map((animationPath) => animationPath.trim())
    .filter(Boolean);
};

export const applyPetRendererConfig = (
  patch: PetControlConfigPatch,
  deps: PetRendererConfigDeps,
  report = true,
): void => {
  const config = deps.getConfig();
  let nextModelPath: string | null = null;
  const previousModelType = config.modelType;
  const previousModelId = config.modelId;

  if (patch.modelType === "live2d" || patch.modelType === "vrm") {
    config.modelType = patch.modelType;
  }

  if (typeof patch.modelId === "string" || patch.modelId === null) {
    config.modelId = patch.modelId;
  }

  if (typeof patch.modelPath === "string" && patch.modelPath.trim().length > 0) {
    const resolvedModelPath =
      /^https?:\/\//i.test(patch.modelPath) || patch.modelPath.startsWith("file:")
        ? patch.modelPath
        : deps.resolveModelPath(patch.modelPath);

    if (resolvedModelPath !== config.modelPath) {
      config.modelPath = resolvedModelPath;
      nextModelPath = resolvedModelPath;
    }
  }

  const modelIdentityChanged =
    previousModelType !== config.modelType || previousModelId !== config.modelId;
  if (modelIdentityChanged) {
    deps.clearAvatarCapabilities();
    if (!nextModelPath && config.modelPath) {
      nextModelPath = config.modelPath;
    }
  }

  if (typeof patch.scale === "number" && Number.isFinite(patch.scale)) {
    config.scale = deps.clampScale(patch.scale);
  }

  if (typeof patch.interactMode === "boolean") {
    deps.setInteractMode(patch.interactMode);
  }

  if (typeof patch.clickThrough === "boolean") {
    config.clickThrough = patch.clickThrough;
    if (config.clickThrough) {
      deps.finishWindowDrag();
      deps.requestMousePassthrough(true, "click-through-config", true);
    }
  }

  if (patch.modelManifest !== undefined) {
    config.modelManifest = patch.modelManifest ?? null;
  }
  if (Array.isArray(patch.emotionPresets)) {
    config.emotionPresets = normalizeEmotionPresets(patch.emotionPresets);
  }
  if (Array.isArray(patch.animationPaths)) {
    config.animationPaths = normalizeAnimationPaths(patch.animationPaths);
  }

  if (patch.lipSyncProfile) {
    config.lipSyncProfile = normalizePetLipSyncProfile(
      patch.lipSyncProfile,
      config.lipSyncProfile,
    );
  }

  if (typeof patch.locked === "boolean") {
    config.locked = patch.locked;
    if (config.locked) {
      deps.finishWindowDrag();
      deps.requestMousePassthrough(false, "locked-state", true);
    }
  }

  if (typeof patch.opacity === "number" && Number.isFinite(patch.opacity)) {
    document.body.style.opacity = `${Math.min(1, Math.max(0.1, patch.opacity))}`;
  }

  if (isPetPlacement(patch.placement)) {
    config.placement = patch.placement;
  }

  if (typeof patch.positionX === "number") {
    config.positionX = patch.positionX;
  } else if (patch.positionX === null) {
    config.positionX = null;
  }

  if (typeof patch.positionY === "number") {
    config.positionY = patch.positionY;
  } else if (patch.positionY === null) {
    config.positionY = null;
  }

  if (nextModelPath) {
    deps.loadModel(nextModelPath);
    return;
  }

  deps.applyLive2DConfig({
    modelManifest: config.modelManifest,
    emotionPresets: config.emotionPresets,
    lipSyncProfile: config.lipSyncProfile,
  });
  deps.applyVrmConfig({ lipSyncProfile: config.lipSyncProfile });
  if (modelIdentityChanged) {
    deps.publishAvatarCapabilities();
  }
  deps.applyModelTransform();

  if (report) {
    deps.reportState(true);
  }
};
