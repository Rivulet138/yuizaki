import * as PIXI from "pixi.js";
import type { Live2DSprite } from "easy-live2d";
import type { PetInteractionBoundsPayload, PetPlacement } from "../shared/pet-control";
import type { CompatiblePixiApp } from "./pet-renderer-core";
import {
  clampVisualAnchorToViewport,
  computeBaseModelScale,
  computeModelTransform,
  resolveVisualPlacementOffset,
  type VisualBounds,
} from "./pet-renderer-transform";

export interface PetRendererTransformConfig {
  modelType: "live2d" | "vrm";
  modelId: string | null;
  modelPath: string;
  modelManifest: {
    modelTransform?: { scale?: number };
    transformDefaults?: { scale?: number };
  } | null;
  scale: number;
  positionX: number | null;
  positionY: number | null;
  placement: PetPlacement;
  lipSyncProfile: unknown;
}

export interface PetRendererTransformDeps {
  getConfig: () => PetRendererTransformConfig;
  getBrowserMode: () => boolean;
  getApp: () => CompatiblePixiApp | null;
  getModel: () => Live2DSprite | null;
  getViewport: () => import("pixi.js").Container | null;
  setViewport: (viewport: import("pixi.js").Container | null) => void;
  getVrmRuntime: () => { applyConfig: (config: Record<string, unknown>) => void } | null;
  getViewportSize: () => { width: number; height: number };
  getBaseScale: () => number | null;
  setBaseScale: (scale: number | null) => void;
  getCalibration: () => {
    embeddedFitScale: number;
    scaleCorrection: number;
    localBounds: unknown;
  };
  getLive2DVisualBounds: () => VisualBounds;
  setInteractionBounds: (bounds: PetInteractionBoundsPayload | null) => void;
  reportRendererMetrics: (reason: string) => void;
  syncMouseCaptureFromLastPoint: (reason: string) => void;
  debug: (message: string, detail: Record<string, unknown>) => void;
  defaultScale: number;
  minScale: number;
  maxScale: number;
  browserMaxScale: number;
}

export const applyPetRendererTransform = (deps: PetRendererTransformDeps): void => {
  const config = deps.getConfig();
  if (config.modelType === "vrm") {
    deps.getVrmRuntime()?.applyConfig({
      modelType: config.modelType,
      modelId: config.modelId,
      modelPath: config.modelPath,
      scale: config.scale,
      positionX: config.positionX,
      positionY: config.positionY,
      placement: config.placement,
      lipSyncProfile: config.lipSyncProfile,
    });
    deps.setInteractionBounds(null);
    deps.reportRendererMetrics("transform-vrm");
    return;
  }

  const model = deps.getModel();
  const app = deps.getApp();
  if (!model || !app) {
    return;
  }

  let viewport = deps.getViewport();
  if (!viewport) {
    viewport = new PIXI.Container();
    viewport.eventMode = "none";
    viewport.interactiveChildren = false;
    app.stage.addChild(viewport);
    deps.setViewport(viewport);
  }

  const { width: viewportWidth, height: viewportHeight } = deps.getViewportSize();
  const baseScaleResult = computeBaseModelScale({
    cachedBaseScale: deps.getBaseScale(),
    model,
    viewportWidth,
    viewportHeight,
  });
  deps.setBaseScale(baseScaleResult.nextCache);

  const calibration = deps.getCalibration();
  const transform = computeModelTransform({
    configScale: config.scale,
    defaultScale: deps.defaultScale,
    minScale: deps.minScale,
    maxScale: deps.getBrowserMode() ? deps.browserMaxScale : deps.maxScale,
    baseScale: baseScaleResult.baseScale * calibration.embeddedFitScale,
    modelCalibrationScale: (
      config.modelManifest?.modelTransform?.scale ??
      config.modelManifest?.transformDefaults?.scale ??
      1
    ) * calibration.scaleCorrection,
    viewportWidth,
    viewportHeight,
    positionX: config.positionX,
    positionY: config.positionY,
    placement: config.placement,
  });

  viewport.position.set(transform.anchorX, transform.anchorY);
  viewport.scale.set(transform.nextScale);
  model.position.set(0, 0);
  const provisionalVisualBounds = deps.getLive2DVisualBounds();
  const desiredAnchor = config.placement === "free"
    ? clampVisualAnchorToViewport({
        candidateX:
          typeof config.positionX === "number"
            ? config.positionX
            : transform.anchorX,
        candidateY:
          typeof config.positionY === "number"
            ? config.positionY
            : transform.anchorY,
        visualWidth: provisionalVisualBounds.width,
        visualHeight: provisionalVisualBounds.height,
        viewportWidth,
        viewportHeight,
      })
    : { x: transform.anchorX, y: transform.anchorY };
  if (config.placement === "free") {
    config.positionX = desiredAnchor.x;
    config.positionY = desiredAnchor.y;
  }

  const placementAdjustment = resolveVisualPlacementOffset({
    placement: config.placement,
    visualBounds: provisionalVisualBounds,
    viewportWidth,
    viewportHeight,
    desiredX: desiredAnchor.x,
    desiredY: desiredAnchor.y,
  });
  if (placementAdjustment.x !== 0 || placementAdjustment.y !== 0) {
    viewport.position.set(
      transform.anchorX + placementAdjustment.x,
      transform.anchorY + placementAdjustment.y,
    );
  }
  const interactionBounds = deps.getLive2DVisualBounds();
  const modelCanvasSize =
    "getModelCanvasSize" in model && typeof model.getModelCanvasSize === "function"
      ? model.getModelCanvasSize()
      : null;
  const localBounds =
    "getLocalBounds" in model && typeof model.getLocalBounds === "function"
      ? model.getLocalBounds()
      : null;

  deps.debug("[PetRenderer][transform] model geometry", {
    configScale: config.scale,
    baseScale: baseScaleResult.baseScale,
    nextScale: transform.nextScale,
    anchorX: transform.anchorX,
    anchorY: transform.anchorY,
    modelCanvasSize,
    localBounds,
    position: { x: viewport.position.x, y: viewport.position.y },
    scale: { x: viewport.scale.x, y: viewport.scale.y },
    anchor: {
      x: "anchor" in model ? model.anchor?.x : undefined,
      y: "anchor" in model ? model.anchor?.y : undefined,
    },
    visualCalibration: calibration.localBounds,
    interactionBounds,
  });

  deps.setInteractionBounds(interactionBounds);
  deps.reportRendererMetrics("transform");
  deps.syncMouseCaptureFromLastPoint("transform");
};
