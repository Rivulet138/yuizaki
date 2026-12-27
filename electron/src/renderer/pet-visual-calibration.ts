import * as PIXI from "pixi.js";
import type { Live2DSprite } from "easy-live2d";
import { logger } from "./logger";
import type { CompatiblePixiApp } from "./pet-renderer-core";
import { clamp } from "./pet-interaction-utils";
import {
  isAlphaBoundsClipped,
  mapAlphaBoundsToLocalBounds,
  projectLocalVisualBounds,
  scanAlphaBounds,
  type VisualBounds,
} from "./pet-renderer-transform";

interface PetVisualCalibrationContext {
  app: CompatiblePixiApp | null;
  model: Live2DSprite | null;
  viewport: PIXI.Container | null;
  destroyed: boolean;
  embeddedActive: boolean;
}

interface PetVisualCalibrationOptions {
  getContext: () => PetVisualCalibrationContext;
  getViewportSize: () => { width: number; height: number };
  applyModelTransform: () => void;
}

export class PetVisualCalibrationController {
  localBounds: VisualBounds | null = null;
  scaleCorrection = 1;
  embeddedFitScale = 1;

  private frame: number | null = null;
  private generation = 0;

  constructor(private readonly options: PetVisualCalibrationOptions) {}

  getVisualBounds(): VisualBounds {
    const { viewport } = this.options.getContext();
    if (!viewport) {
      return { x: 0, y: 0, width: 1, height: 1 };
    }

    const localBounds = this.localBounds ?? viewport.getLocalBounds();
    return projectLocalVisualBounds({
      localBounds,
      positionX: viewport.position.x,
      positionY: viewport.position.y,
      scaleX: viewport.scale.x,
      scaleY: viewport.scale.y,
    });
  }

  invalidate(): void {
    this.embeddedFitScale = 1;
    this.generation += 1;
    this.localBounds = null;
    this.scaleCorrection = 1;
    this.cancelFrame();
  }

  cancelPending(): void {
    this.generation += 1;
    this.cancelFrame();
  }

  schedule(): void {
    const context = this.options.getContext();
    if (
      !context.app ||
      !context.model ||
      !context.viewport ||
      context.destroyed ||
      !context.embeddedActive
    ) {
      return;
    }

    this.generation += 1;
    const generation = this.generation;
    this.cancelFrame();

    const waitForStableFrame = () => {
      if (
        generation !== this.generation ||
        this.options.getContext().destroyed
      ) {
        return;
      }
      this.frame = null;
      this.options
        .getContext()
        .app?.ticker.addOnce(
          () => this.calibrate(generation),
          this,
          PIXI.UPDATE_PRIORITY.UTILITY,
        );
    };

    this.frame = window.requestAnimationFrame(waitForStableFrame);
  }

  private calibrate(generation: number): void {
    let context = this.options.getContext();
    if (
      generation !== this.generation ||
      !context.app ||
      !context.model ||
      !context.viewport
    ) {
      return;
    }

    // The first transform can run before easy-live2d has populated the
    // model's local bounds. Re-run placement on a stable ticker frame so a
    // zero-sized result cannot pin the model outside the viewport.
    this.options.applyModelTransform();
    context = this.options.getContext();
    if (!context.viewport) return;
    const nominal = context.viewport.getLocalBounds();
    if (
      !Number.isFinite(nominal.x) ||
      !Number.isFinite(nominal.y) ||
      !Number.isFinite(nominal.width) ||
      !Number.isFinite(nominal.height) ||
      nominal.width <= 0 ||
      nominal.height <= 0
    ) {
      return;
    }

    // Sample from the center because a docked-edge framebuffer can contain a
    // clipped slice that does not represent the model's complete visual area.
    const scaleX = context.viewport.scale.x;
    const scaleY = context.viewport.scale.y;
    this.localBounds = null;
    const { width: viewportWidth, height: viewportHeight } =
      this.options.getViewportSize();
    context.viewport.position.set(
      viewportWidth / 2 - (nominal.x + nominal.width / 2) * scaleX,
      viewportHeight / 2 - (nominal.y + nominal.height / 2) * scaleY,
    );
    const readAfterStableFrames = () => {
      if (
        generation !== this.generation ||
        this.options.getContext().destroyed
      ) {
        return;
      }
      this.frame = null;
      this.readCalibration(generation, nominal);
    };
    this.frame = window.requestAnimationFrame(() => {
      this.frame = window.requestAnimationFrame(readAfterStableFrames);
    });
  }

  private readCalibration(generation: number, nominal: VisualBounds): void {
    const context = this.options.getContext();
    if (generation !== this.generation || !context.app || !context.viewport) {
      return;
    }

    try {
      // easy-live2d renders into Pixi's default framebuffer. Read after the
      // temporary centered placement has rendered to capture visible alpha.
      context.app.renderer.render(context.app.stage);
      const webGlRenderer = context.app
        .renderer as typeof context.app.renderer & {
        gl?: WebGLRenderingContext | WebGL2RenderingContext;
      };
      const gl = webGlRenderer.gl;
      if (!gl) {
        throw new Error("WebGL framebuffer is unavailable");
      }
      const pixelWidth = gl.drawingBufferWidth;
      const pixelHeight = gl.drawingBufferHeight;
      const pixels = new Uint8Array(pixelWidth * pixelHeight * 4);
      gl.readPixels(
        0,
        0,
        pixelWidth,
        pixelHeight,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels,
      );
      const framebufferAlphaBounds = scanAlphaBounds({
        pixels,
        width: pixelWidth,
        height: pixelHeight,
      });
      if (!framebufferAlphaBounds) {
        logger.warn(
          "[PetRenderer] Live2D visual calibration returned no visible pixels",
        );
        this.restorePlacement();
        return;
      }
      if (
        isAlphaBoundsClipped({
          alphaBounds: framebufferAlphaBounds,
          width: pixelWidth,
          height: pixelHeight,
        })
      ) {
        logger.info(
          "[PetRenderer] Live2D visual calibration skipped clipped framebuffer bounds",
          JSON.stringify({
            alphaBounds: framebufferAlphaBounds,
            framebuffer: { width: pixelWidth, height: pixelHeight },
          }),
        );
        this.restorePlacement();
        return;
      }
      if (generation !== this.generation) {
        return;
      }

      const topDownAlphaBounds = {
        ...framebufferAlphaBounds,
        y:
          pixelHeight -
          framebufferAlphaBounds.y -
          framebufferAlphaBounds.height,
      };
      const { width: viewportWidth, height: viewportHeight } =
        this.options.getViewportSize();
      const screenBounds = mapAlphaBoundsToLocalBounds({
        extractionFrame: {
          x: 0,
          y: 0,
          width: viewportWidth,
          height: viewportHeight,
        },
        pixelWidth,
        pixelHeight,
        alphaBounds: topDownAlphaBounds,
      });
      const scaleX = context.viewport.scale.x;
      const scaleY = context.viewport.scale.y;
      const currentVisibleWidth = Math.max(1, screenBounds.width);
      const currentVisibleHeight = Math.max(1, screenBounds.height);
      const targetVisibleWidth = Math.max(1, viewportWidth * 0.36);
      const targetVisibleHeight = Math.max(1, viewportHeight * 0.78);
      const calibrationCorrection = Math.min(
        targetVisibleWidth / currentVisibleWidth,
        targetVisibleHeight / currentVisibleHeight,
      );
      this.scaleCorrection = clamp(calibrationCorrection, 1, 16);
      this.localBounds = {
        x: (screenBounds.x - context.viewport.position.x) / scaleX,
        y: (screenBounds.y - context.viewport.position.y) / scaleY,
        width: screenBounds.width / Math.abs(scaleX),
        height: screenBounds.height / Math.abs(scaleY),
      };
      this.options.applyModelTransform();
      logger.info(
        "[PetRenderer] Live2D visual calibration complete",
        JSON.stringify({
          nominal: {
            x: nominal.x,
            y: nominal.y,
            width: nominal.width,
            height: nominal.height,
          },
          framebufferAlphaBounds,
          visualLocalBounds: this.localBounds,
          finalVisualBounds: this.getVisualBounds(),
          visualScaleCorrection: this.scaleCorrection,
          viewport: { width: viewportWidth, height: viewportHeight },
          framebuffer: { width: pixelWidth, height: pixelHeight },
        }),
      );
    } catch (error) {
      logger.warn("[PetRenderer] Live2D visual calibration failed:", error);
      this.restorePlacement();
    }
  }

  private restorePlacement(): void {
    this.localBounds = null;
    this.scaleCorrection = 1;
    this.options.applyModelTransform();
  }

  private cancelFrame(): void {
    if (this.frame === null) return;
    window.cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}
