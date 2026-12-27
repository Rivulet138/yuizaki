import type { Live2DSprite } from "easy-live2d";
import type * as PIXI from "pixi.js";
import type { CompatiblePixiApp } from "./pet-renderer-core";
import { destroyCurrentModel } from "./pet-model-runtime";
import type { Live2DRuntimeAdapter } from "./runtime/live2d-runtime-adapter";
import type { PetRuntimeAdapter } from "./runtime/pet-runtime-adapter";

export interface PetRendererDisposalDeps {
  invalidateVisualCalibration: () => void;
  beginModelLoadGeneration: () => void;
  destroyEmbodiment: () => void;
  cancelHoverMove: () => void;
  clearAvatarScheduling: () => void;
  destroyGesture: () => void;
  destroyAdjustment: () => void;
  destroyMouseCapture: () => void;
  clearWindowDragFailsafe: () => void;
  destroyPlacementPersistence: () => void;
  destroyQuickMenu: () => void;
  stopPerformanceController: () => void;
  detachGlobalListeners: () => void;
  getApp: () => CompatiblePixiApp | null;
  getModel: () => Live2DSprite | null;
  setModel: (model: Live2DSprite | null) => void;
  getLive2dViewport: () => PIXI.Container | null;
  setLive2dViewport: (viewport: PIXI.Container | null) => void;
  getLive2dRuntime: () => Live2DRuntimeAdapter | null;
  setLive2dRuntime: (runtime: Live2DRuntimeAdapter | null) => void;
  getVrmRuntime: () => PetRuntimeAdapter | null;
  setVrmRuntime: (runtime: PetRuntimeAdapter | null) => void;
  setApp: (app: CompatiblePixiApp | null) => void;
}

export const disposePetRenderer = (deps: PetRendererDisposalDeps): void => {
  deps.invalidateVisualCalibration();
  deps.beginModelLoadGeneration();
  deps.destroyEmbodiment();
  deps.cancelHoverMove();
  deps.clearAvatarScheduling();

  deps.destroyGesture();
  deps.destroyAdjustment();

  deps.destroyMouseCapture();
  deps.clearWindowDragFailsafe();
  deps.destroyPlacementPersistence();
  deps.destroyQuickMenu();

  deps.stopPerformanceController();
  deps.detachGlobalListeners();

  const app = deps.getApp();
  const model = deps.getModel();
  if (model) {
    deps.setModel(destroyCurrentModel(app, model));
  }

  const viewport = deps.getLive2dViewport();
  if (viewport) {
    app?.stage.removeChild(viewport);
    viewport.destroy();
    deps.setLive2dViewport(null);
  }

  const live2dRuntime = deps.getLive2dRuntime();
  if (live2dRuntime) {
    live2dRuntime.destroy();
    deps.setLive2dRuntime(null);
  }

  const vrmRuntime = deps.getVrmRuntime();
  if (vrmRuntime) {
    vrmRuntime.destroy();
    deps.setVrmRuntime(null);
  }

  if (app) {
    app.destroy(true);
    deps.setApp(null);
  }
};
