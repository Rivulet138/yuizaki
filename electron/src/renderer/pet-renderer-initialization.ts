import "pixi.js/unsafe-eval";
import * as PIXI from "pixi.js";
import { Config as Live2DConfig } from "easy-live2d";
import { createPixiApp, getPixiCanvas, type CompatiblePixiApp } from "./pet-renderer-core";

export interface PetRendererInitializationDeps {
  isDestroyed: () => boolean;
  getViewportSize: () => { width: number; height: number };
  getRenderBudget: () => {
    antialias: boolean;
    dprCap: number;
    powerPreference: string;
  };
  getContainer: () => HTMLElement;
  setApp: (app: CompatiblePixiApp | null) => void;
  setCanvas: (canvas: HTMLCanvasElement | null) => void;
  initializeRenderCoordinator: (ticker: PIXI.Ticker) => void;
  createAdjustmentController: () => void;
  getEmbeddedActive: () => boolean;
  setupGlobalListeners: (active: boolean) => void;
  setupModelInteractivity: () => void;
  setupIPCListeners: () => void;
  showNotice: (text: string) => void;
  restoringNotice: string;
  rendererReady: () => void;
  reportRendererMetrics: (reason: string) => void;
}

export const initializePetRenderer = async (
  deps: PetRendererInitializationDeps,
): Promise<void> => {
  (window as typeof window & { PIXI?: typeof PIXI }).PIXI = PIXI;
  Live2DConfig.MotionGroupIdle = "Idle";
  Live2DConfig.MouseFollow = false;

  const viewport = deps.getViewportSize();
  const budget = deps.getRenderBudget();
  const initializedApp = await createPixiApp({
    width: viewport.width,
    height: viewport.height,
    backgroundAlpha: 0,
    antialias: budget.antialias,
    resolution: Math.min(window.devicePixelRatio || 1, budget.dprCap),
    autoDensity: true,
    powerPreference: budget.powerPreference,
    eventMode: "none",
    eventFeatures: {
      move: false,
      globalMove: false,
      click: false,
      wheel: false,
    },
  });
  if (deps.isDestroyed()) {
    initializedApp.destroy(true);
    return;
  }
  deps.setApp(initializedApp);
  deps.initializeRenderCoordinator(initializedApp.ticker);

  if ("eventMode" in initializedApp.stage) {
    (initializedApp.stage as PIXI.Container & { eventMode?: string }).eventMode =
      "none";
  }

  if ("interactiveChildren" in initializedApp.stage) {
    (
      initializedApp.stage as PIXI.Container & { interactiveChildren?: boolean }
    ).interactiveChildren = false;
  }

  if (
    "renderer" in initializedApp &&
    initializedApp.renderer &&
    "events" in initializedApp.renderer
  ) {
    const events = (
      initializedApp.renderer as PIXI.Renderer & {
        events?: {
          features?: {
            move?: boolean;
            globalMove?: boolean;
            click?: boolean;
            wheel?: boolean;
          };
        };
      }
    ).events;

    if (events?.features) {
      events.features.move = false;
      events.features.globalMove = false;
      events.features.click = false;
      events.features.wheel = false;
    }
  }

  const canvas = getPixiCanvas(initializedApp);
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.touchAction = "none";
  canvas.style.cursor = "default";
  deps.setCanvas(canvas);
  deps.getContainer().appendChild(canvas);

  deps.createAdjustmentController();
  const embeddedActive = deps.getEmbeddedActive();
  deps.setupGlobalListeners(embeddedActive);
  deps.setupModelInteractivity();
  deps.setupIPCListeners();
  deps.showNotice(deps.restoringNotice);
  // Live2D resolves its ready promise from a render frame. Keep the Pixi
  // ticker alive while the initial model is loading, even if this window is
  // still hidden. The visibility policy is restored after load settles.
  if (embeddedActive) initializedApp.ticker.start();
  else initializedApp.ticker.stop();
  deps.rendererReady();
  deps.reportRendererMetrics("init");
};
