import * as PIXI from "pixi.js";
import { t } from "@/i18n";
import type { Live2DSprite } from "easy-live2d";
import type {
  AvatarManifest,
  PetCompanionIdleProfile,
  PetEmotionPreset,
  PetLipSyncProfile,
  PetPlacement,
} from "../shared/pet-control";
import type { PetRuntimeAdapter } from "./runtime/pet-runtime-adapter";
import { Live2DRuntimeAdapter } from "./runtime/live2d-runtime-adapter";
import { type CompatiblePixiApp, getReadableError } from "./pet-renderer-core";

export interface PetRendererModelLoadingConfig {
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
  lipSyncProfile: PetLipSyncProfile;
}

export interface PetRendererModelLoadingDeps {
  getApp: () => CompatiblePixiApp | null;
  isDestroyed: () => boolean;
  isEmbeddedActive: () => boolean;
  getConfig: () => PetRendererModelLoadingConfig;
  getContainer: () => HTMLElement;
  getModel: () => Live2DSprite | null;
  setModel: (model: Live2DSprite | null) => void;
  getLive2dViewport: () => PIXI.Container | null;
  setLive2dViewport: (viewport: PIXI.Container | null) => void;
  getLive2dRuntime: () => Live2DRuntimeAdapter | null;
  setLive2dRuntime: (runtime: Live2DRuntimeAdapter | null) => void;
  getVrmRuntime: () => PetRuntimeAdapter | null;
  setVrmRuntime: (runtime: PetRuntimeAdapter | null) => void;
  getCompanionIdleProfile: () => PetCompanionIdleProfile;
  resolveAnimationPaths: () => string[];
  beginModelLoadGeneration: () => number;
  getModelLoadGeneration: () => number;
  loadRuntimeWithRecovery: (
    load: () => Promise<void>,
    generation: number,
    modelType: "live2d" | "vrm",
    cancelPendingLoad?: () => void,
  ) => Promise<void>;
  showNotice: (text: string) => void;
  hideNotice: () => void;
  reportModelLoadTerminal: (
    modelType: "live2d" | "vrm",
    modelPath: string,
    error: unknown,
  ) => void;
  applyRuntimePerformancePolicy: () => void;
  publishAvatarCapabilities: () => void;
  reportState: (force?: boolean) => void;
  startPerformanceController: () => void;
  clearAvatarCapabilities: () => void;
  invalidateLive2DVisualCalibration: () => void;
  resetLive2dBaseScale: () => void;
  clearAvatarScheduling: () => void;
  installEasyLive2DInteractivity: () => void;
  setupModelInteractivity: () => void;
  applyModelTransform: () => void;
  scheduleLive2DVisualCalibration: () => void;
  syncMouseCaptureFromLastPoint: (reason: string, immediate?: boolean) => void;
  markActivity: (reason: string) => void;
}

export const loadPetRendererModel = async (
  modelPath: string,
  propagateFailure: boolean,
  deps: PetRendererModelLoadingDeps,
): Promise<void> => {
  const app = deps.getApp();
  if (!app || deps.isDestroyed() || !deps.isEmbeddedActive()) {
    return;
  }

  // A hidden Electron window may have its ticker paused by the performance
  // controller. Model loading must still receive render frames.
  app.ticker.start();
  const loadGeneration = deps.beginModelLoadGeneration();
  const config = deps.getConfig();
  const modelLabel = config.modelType === "vrm" ? "VRM" : "Live2D";
  deps.showNotice(t("petRenderer.loadingModel", { model: modelLabel }));
  const reusableRuntime = config.modelType === "vrm"
    ? deps.getVrmRuntime()
    : deps.getLive2dRuntime();

  if (reusableRuntime) {
    try {
      await deps.loadRuntimeWithRecovery(
        () => reusableRuntime.loadModel({ modelPath, animationPaths: deps.resolveAnimationPaths() }),
        loadGeneration,
        config.modelType,
        () => reusableRuntime.cancelPendingLoad?.(),
      );
      if (loadGeneration !== deps.getModelLoadGeneration()) return;
      reusableRuntime.setCompanionIdleProfile?.(deps.getCompanionIdleProfile());
      deps.applyRuntimePerformancePolicy();
      deps.publishAvatarCapabilities();
      deps.reportState(true);
    } catch (error) {
      if (loadGeneration !== deps.getModelLoadGeneration()) return;
      deps.reportModelLoadTerminal(config.modelType, modelPath, error);
      deps.showNotice(
        t("petRenderer.loadFailed", {
          model: modelLabel,
          detail: error instanceof Error ? ` ${error.message}` : "",
        }),
      );
      deps.reportState(true);
      if (propagateFailure) throw error;
    }
    deps.startPerformanceController();
    return;
  }

  deps.clearAvatarCapabilities();
  deps.invalidateLive2DVisualCalibration();
  deps.resetLive2dBaseScale();
  deps.clearAvatarScheduling();
  deps.getLive2dRuntime()?.destroy();
  deps.getVrmRuntime()?.destroy();
  deps.setLive2dRuntime(null);
  deps.setVrmRuntime(null);
  // Publish the teardown boundary immediately so the main process cannot keep
  // advertising the previous model as ready during a replacement.
  deps.reportState(true);

  if (config.modelType !== "live2d") {
    try {
      const { VrmRuntimeAdapter } = await import("./runtime/vrm-runtime-adapter");
      if (deps.isDestroyed() || loadGeneration !== deps.getModelLoadGeneration()) return;
      const runtime = new VrmRuntimeAdapter({
        container: deps.getContainer(),
        config,
        showNotice: (text) => deps.showNotice(text),
        hideNotice: () => deps.hideNotice(),
        reportState: (force) => deps.reportState(force),
        markActivity: (reason) => deps.markActivity(reason),
      });
      deps.setVrmRuntime(runtime);
      deps.applyRuntimePerformancePolicy();
      await deps.loadRuntimeWithRecovery(
        () => runtime.loadModel({ modelPath, animationPaths: deps.resolveAnimationPaths() }),
        loadGeneration,
        "vrm",
        () => runtime.cancelPendingLoad?.(),
      );
      if (loadGeneration !== deps.getModelLoadGeneration()) return;
      runtime.setCompanionIdleProfile?.(deps.getCompanionIdleProfile());
      deps.applyRuntimePerformancePolicy();
      deps.publishAvatarCapabilities();
      deps.reportState(true);
    } catch (error) {
      if (loadGeneration !== deps.getModelLoadGeneration()) return;
      deps.reportModelLoadTerminal("vrm", modelPath, error);
      deps.showNotice(`Failed to load VRM model: ${error instanceof Error ? error.message : String(error)}`);
      console.error("[PetRenderer] failed to load VRM model:", error);
      deps.reportState(true);
      if (propagateFailure) throw error;
    }
    deps.startPerformanceController();
    return;
  }

  try {
    const runtime = new Live2DRuntimeAdapter({
      app,
      getModel: () => deps.getModel(),
      setModel: (model) => deps.setModel(model),
      getViewport: () => deps.getLive2dViewport(),
      ensureViewport: () => {
        const currentApp = deps.getApp();
        if (!currentApp) {
          throw new Error("Pixi app not initialized");
        }
        const currentViewport = deps.getLive2dViewport();
        if (currentViewport) return currentViewport;
        const viewport = new PIXI.Container();
        viewport.eventMode = "none";
        viewport.interactiveChildren = false;
        currentApp.stage.addChild(viewport);
        deps.setLive2dViewport(viewport);
        return viewport;
      },
      config,
      showNotice: (text) => deps.showNotice(text),
      hideNotice: () => deps.hideNotice(),
      installEasyLive2DInteractivity: () => deps.installEasyLive2DInteractivity(),
      setupModelInteractivity: () => deps.setupModelInteractivity(),
      applyModelTransform: () => deps.applyModelTransform(),
      scheduleVisualCalibration: () => deps.scheduleLive2DVisualCalibration(),
      reportState: (force) => deps.reportState(force),
      syncMouseCaptureFromLastPoint: (reason, immediate) =>
        deps.syncMouseCaptureFromLastPoint(reason, immediate),
      markActivity: (reason) => deps.markActivity(reason),
    });
    deps.setLive2dRuntime(runtime);
    await deps.loadRuntimeWithRecovery(
      () => runtime.loadModel({ modelPath, animationPaths: deps.resolveAnimationPaths() }),
      loadGeneration,
      "live2d",
      () => runtime.cancelPendingLoad?.(),
    );
    if (loadGeneration !== deps.getModelLoadGeneration()) return;
    runtime.setCompanionIdleProfile?.(deps.getCompanionIdleProfile());
    deps.scheduleLive2DVisualCalibration();
    deps.publishAvatarCapabilities();
    console.info("[PetRenderer] model loaded:", modelPath);
  } catch (error) {
    if (loadGeneration !== deps.getModelLoadGeneration()) return;
    deps.reportModelLoadTerminal("live2d", modelPath, error);
    deps.showNotice(getReadableError(error));
    if (propagateFailure) throw error;
    console.error("[PetRenderer] failed to load model:", error);
    deps.reportState(true);
  }
  deps.startPerformanceController();
};
