import type { DesktopPetEventName } from "../shared/plugin";
import type { Live2DBehaviorState } from "./runtime/live2d-behavior-controller";
import {
  setupPetRendererModelInteractivity,
  type PetRendererModelInteractivityOptions,
} from "./pet-renderer-model-interactivity";

export interface PetRendererModelInteractivityBindingContext {
  isInstalled: () => boolean;
  markInstalled: () => void;
  getCanvas: () => HTMLCanvasElement | null;
  getState: PetRendererModelInteractivityOptions["getState"];
  getCanvasPointFromClient: PetRendererModelInteractivityOptions["getCanvasPointFromClient"];
  isPointInsideInteractionArea: PetRendererModelInteractivityOptions["isPointInsideInteractionArea"];
  setLastMouseClientPoint: (point: { x: number; y: number }) => void;
  setMouseDownOnModel: (value: boolean) => void;
  setDragMoved: (value: boolean) => void;
  setModelHovering: (value: boolean) => void;
  setAttentionFromClientPoint: (
    point: { x: number; y: number } | null,
    strength: number,
    durationMs: number,
  ) => void;
  setBehaviorState: (state: Live2DBehaviorState, durationMs?: number) => void;
  scheduleLongPressMenu: (point: { x: number; y: number }) => void;
  clearLongPressTimer: () => void;
  markActivity: (reason: string) => void;
  requestMousePassthrough: (
    ignore: boolean,
    reason: string,
    immediate?: boolean,
  ) => void;
  beginWindowDrag: (
    screenPoint: { x: number; y: number },
    clientPoint: { x: number; y: number },
  ) => void;
  setPointerCapture: (pointerId: number) => void;
  releasePointerCapture: (pointerId: number) => void;
  updateCursor: (hoveringModel: boolean) => void;
  handleWindowMouseMove: (event: MouseEvent) => void;
  handleWindowMouseUp: (event: MouseEvent) => void;
  showQuickMenu: (clientX: number, clientY: number) => void;
  emitPetEvent: (
    event: DesktopPetEventName,
    payload: Record<string, unknown>,
  ) => void;
}

export const bindPetRendererModelInteractivity = (
  context: PetRendererModelInteractivityBindingContext,
): void => {
  if (context.isInstalled()) {
    return;
  }
  context.markInstalled();

  setupPetRendererModelInteractivity({
    canvas: context.getCanvas(),
    getState: context.getState,
    getCanvasPointFromClient: context.getCanvasPointFromClient,
    isPointInsideInteractionArea: context.isPointInsideInteractionArea,
    setLastMouseClientPoint: context.setLastMouseClientPoint,
    setMouseDownOnModel: context.setMouseDownOnModel,
    setDragMoved: context.setDragMoved,
    setModelHovering: context.setModelHovering,
    setAttentionFromClientPoint: context.setAttentionFromClientPoint,
    setBehaviorState: context.setBehaviorState,
    scheduleLongPressMenu: context.scheduleLongPressMenu,
    clearLongPressTimer: context.clearLongPressTimer,
    markActivity: context.markActivity,
    requestMousePassthrough: context.requestMousePassthrough,
    beginWindowDrag: context.beginWindowDrag,
    setPointerCapture: context.setPointerCapture,
    releasePointerCapture: context.releasePointerCapture,
    updateCursor: context.updateCursor,
    handleWindowMouseMove: context.handleWindowMouseMove,
    handleWindowMouseUp: context.handleWindowMouseUp,
    showQuickMenu: context.showQuickMenu,
    emitPetEvent: context.emitPetEvent,
  });
};
