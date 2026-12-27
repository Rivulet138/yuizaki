import { afterEach, describe, expect, it, vi } from "vitest";
import { PetVisualCalibrationController } from "./pet-visual-calibration";

vi.mock("pixi.js", () => ({ UPDATE_PRIORITY: { UTILITY: 7 } }));
vi.mock("./logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

interface MockViewport {
  getLocalBounds: () => { x: number; y: number; width: number; height: number };
  position: { x: number; y: number; set: (x: number, y: number) => void };
  scale: { x: number; y: number; set: (x: number, y: number) => void };
}

const createCalibrationHarness = () => {
  let nextFrameId = 1;
  const frames = new Map<number, FrameRequestCallback>();
  let tickerCallback: (() => void) | undefined;
  const cancelAnimationFrame = vi.fn((id: number) => frames.delete(id));
  vi.stubGlobal("window", {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = nextFrameId++;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame,
  });

  const viewport: MockViewport = {
    getLocalBounds: () => ({ x: 0, y: 0, width: 30, height: 40 }),
    position: {
      x: 0,
      y: 0,
      set(x, y) {
        this.x = x;
        this.y = y;
      },
    },
    scale: {
      x: 2,
      y: 2,
      set(x, y) {
        this.x = x;
        this.y = y;
      },
    },
  };
  const readPixels = vi.fn(
    (
      _x: number,
      _y: number,
      _width: number,
      _height: number,
      _format: number,
      _type: number,
      pixels: Uint8Array,
    ) => {
      for (const [x, y] of [
        [2, 2],
        [3, 2],
        [2, 3],
        [3, 3],
      ]) {
        pixels[(y * 6 + x) * 4 + 3] = 255;
      }
    },
  );
  const app = {
    ticker: {
      addOnce: vi.fn((callback: () => void) => {
        tickerCallback = callback;
      }),
    },
    stage: {},
    renderer: {
      render: vi.fn(),
      gl: {
        drawingBufferWidth: 6,
        drawingBufferHeight: 6,
        RGBA: 1,
        UNSIGNED_BYTE: 2,
        readPixels,
      },
    },
  };
  const context = {
    app: app as never,
    model: {} as never,
    viewport: viewport as never,
    destroyed: false,
    embeddedActive: true,
  };
  const applyModelTransform = vi.fn();
  const controller = new PetVisualCalibrationController({
    getContext: () => context,
    getViewportSize: () => ({ width: 80, height: 60 }),
    applyModelTransform,
  });

  const runNextFrame = () => {
    const next = frames.entries().next().value as
      [number, FrameRequestCallback] | undefined;
    if (!next) throw new Error("Expected a pending animation frame");
    frames.delete(next[0]);
    next[1](0);
  };

  return {
    app,
    applyModelTransform,
    cancelAnimationFrame,
    context,
    controller,
    frames,
    runNextFrame,
    viewport,
    getTickerCallback: () => tickerCallback,
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PetVisualCalibrationController", () => {
  it("samples after stable frames using the embedded viewport and reapplies placement", () => {
    const harness = createCalibrationHarness();
    harness.controller.schedule();
    expect(harness.frames.size).toBe(1);

    harness.runNextFrame();
    expect(harness.app.ticker.addOnce).toHaveBeenCalledWith(
      expect.any(Function),
      harness.controller,
      7,
    );
    harness.getTickerCallback()?.();
    expect(harness.viewport.position).toMatchObject({ x: 10, y: -10 });

    harness.runNextFrame();
    expect(harness.frames.size).toBe(1);
    harness.runNextFrame();

    expect(harness.app.renderer.render).toHaveBeenCalledTimes(1);
    expect(harness.controller.localBounds).toEqual(
      expect.objectContaining({
        x: expect.any(Number),
        y: expect.any(Number),
        width: expect.any(Number),
        height: expect.any(Number),
      }),
    );
    expect(harness.controller.scaleCorrection).toBeGreaterThan(1);
    expect(harness.applyModelTransform).toHaveBeenCalledTimes(2);
  });

  it("cancels pending frames and ignores a stale ticker callback after invalidation", () => {
    const harness = createCalibrationHarness();
    harness.controller.localBounds = { x: 1, y: 2, width: 3, height: 4 };
    harness.controller.scaleCorrection = 2;
    harness.controller.embeddedFitScale = 1.5;
    harness.controller.schedule();
    harness.runNextFrame();
    const staleTickerCallback = harness.getTickerCallback();

    harness.controller.invalidate();
    staleTickerCallback?.();

    expect(harness.controller.localBounds).toBeNull();
    expect(harness.controller.scaleCorrection).toBe(1);
    expect(harness.controller.embeddedFitScale).toBe(1);
    expect(harness.app.renderer.render).not.toHaveBeenCalled();
    expect(harness.applyModelTransform).not.toHaveBeenCalled();

    harness.controller.schedule();
    const pendingFrame = harness.frames.keys().next().value as number;
    harness.controller.cancelPending();
    expect(harness.cancelAnimationFrame).toHaveBeenCalledWith(pendingFrame);
    expect(harness.frames.size).toBe(0);
  });

  it.each(["empty", "clipped", "failure"] as const)(
    "restores placement when framebuffer sampling is %s",
    (mode) => {
      const harness = createCalibrationHarness();
      harness.app.renderer.gl.readPixels.mockImplementation((...args) => {
        if (mode === "failure") throw new Error("GPU read failed");
        if (mode === "clipped") args[6][3] = 255;
      });
      harness.controller.schedule();
      harness.runNextFrame();
      harness.getTickerCallback()?.();
      harness.runNextFrame();
      harness.runNextFrame();

      expect(harness.controller.localBounds).toBeNull();
      expect(harness.controller.scaleCorrection).toBe(1);
      expect(harness.applyModelTransform).toHaveBeenCalledTimes(2);
    },
  );

  it("does not schedule while the embedded renderer is inactive", () => {
    const harness = createCalibrationHarness();
    harness.context.embeddedActive = false;

    harness.controller.schedule();

    expect(harness.frames.size).toBe(0);
  });
});
