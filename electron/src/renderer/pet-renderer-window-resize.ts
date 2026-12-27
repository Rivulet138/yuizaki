import type { CompatiblePixiApp } from "./pet-renderer-core";

export interface PetRendererResizeContext {
  getApp: () => CompatiblePixiApp | null;
  resetLive2DBaseScale: () => void;
  invalidateLive2DVisualCalibration: () => void;
  getVrmRuntime: () => { resize: (width: number, height: number) => void } | null;
  applyModelTransform: () => void;
  isBrowserMode: () => boolean;
  scheduleLive2DVisualCalibration: () => void;
  reportRendererMetrics: (reason: string) => void;
  syncMouseCaptureFromLastPoint: (reason: string, immediate?: boolean) => void;
}

export const resizePetRenderer = (
  width: number,
  height: number,
  context: PetRendererResizeContext,
): void => {
  const app = context.getApp();
  if (!app) {
    return;
  }

  app.renderer.resize(width, height);
  context.resetLive2DBaseScale();
  context.invalidateLive2DVisualCalibration();
  context.getVrmRuntime()?.resize(width, height);
  context.applyModelTransform();
  if (context.isBrowserMode()) {
    context.scheduleLive2DVisualCalibration();
  }
  context.reportRendererMetrics("resize");
  context.syncMouseCaptureFromLastPoint("resize", true);
};
