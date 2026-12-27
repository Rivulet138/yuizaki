import type { DesktopPetEventName } from "../shared/plugin";
import { resolvePointerDragStart } from "./pet-interaction-controller";
import {
  extractClientPoint,
  extractMouseButton,
  extractScreenPoint,
} from "./pet-interaction-utils";
import type { Live2DBehaviorState } from "./runtime/live2d-behavior-controller";

interface ClientPoint {
  x: number;
  y: number;
}

export interface PetRendererModelInteractivityOptions {
  canvas: HTMLCanvasElement | null;
  getState: () => {
    clickThrough: boolean;
    interactMode: boolean;
    locked: boolean;
    draggingWindow: boolean;
  };
  getCanvasPointFromClient: (
    clientX: number,
    clientY: number,
  ) => ClientPoint | null;
  isPointInsideInteractionArea: (
    x: number,
    y: number,
    buffer: number,
  ) => boolean;
  setLastMouseClientPoint: (point: ClientPoint) => void;
  setMouseDownOnModel: (value: boolean) => void;
  setDragMoved: (value: boolean) => void;
  setModelHovering: (value: boolean) => void;
  setAttentionFromClientPoint: (
    point: ClientPoint | null,
    strength: number,
    durationMs: number,
  ) => void;
  setBehaviorState: (state: Live2DBehaviorState, durationMs?: number) => void;
  scheduleLongPressMenu: (point: ClientPoint) => void;
  clearLongPressTimer: () => void;
  markActivity: (reason: string) => void;
  requestMousePassthrough: (
    ignore: boolean,
    reason: string,
    immediate?: boolean,
  ) => void;
  beginWindowDrag: (screenPoint: ClientPoint, clientPoint: ClientPoint) => void;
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

export function setupPetRendererModelInteractivity(
  options: PetRendererModelInteractivityOptions,
): void {
  const safeHitTest = (event: Event): boolean => {
    const clientPoint = extractClientPoint(event);
    if (!clientPoint) {
      return false;
    }
    const canvasPoint = options.getCanvasPointFromClient(
      clientPoint.x,
      clientPoint.y,
    );
    if (!canvasPoint) {
      return false;
    }
    return options.isPointInsideInteractionArea(
      canvasPoint.x,
      canvasPoint.y,
      4,
    );
  };

  options.canvas?.addEventListener("pointerdown", (event: PointerEvent) => {
    const state = options.getState();
    if (state.clickThrough) {
      return;
    }

    const hit = safeHitTest(event);
    const button = extractMouseButton(event);
    const dragStart = resolvePointerDragStart({
      button,
      hitModel: hit,
      interactMode: state.interactMode,
      locked: state.locked,
    });
    if (!dragStart.modelInteraction && !dragStart.shouldStart) {
      return;
    }

    const clientPoint = extractClientPoint(event);
    if (clientPoint) {
      options.setLastMouseClientPoint(clientPoint);
    }

    options.setMouseDownOnModel(dragStart.modelInteraction);
    options.setDragMoved(false);
    if (dragStart.modelInteraction) {
      options.setModelHovering(true);
      options.setAttentionFromClientPoint(clientPoint, 0.9, 1700);
      options.setBehaviorState("curious", 1400);
      if (clientPoint) {
        options.scheduleLongPressMenu(clientPoint);
      }
      options.markActivity("model-mousedown");
    } else {
      options.setModelHovering(false);
      options.clearLongPressTimer();
      options.markActivity("adjustment-mousedown");
    }
    options.requestMousePassthrough(false, "model-mousedown", true);

    if (!dragStart.shouldStart) {
      event.stopPropagation?.();
      event.preventDefault?.();
      return;
    }

    const fallbackClientPoint = clientPoint ?? {
      x: event.clientX ?? 0,
      y: event.clientY ?? 0,
    };
    const screenPoint = extractScreenPoint(event) ?? {
      x: fallbackClientPoint.x,
      y: fallbackClientPoint.y,
    };

    options.beginWindowDrag(screenPoint, fallbackClientPoint);
    options.requestMousePassthrough(false, "drag-lock", true);
    options.setPointerCapture(event.pointerId);
    options.updateCursor(true);

    event.stopPropagation?.();
    event.preventDefault?.();
  });

  options.canvas?.addEventListener("contextmenu", (event: MouseEvent) => {
    if (options.getState().clickThrough) {
      return;
    }

    if (!safeHitTest(event)) {
      return;
    }

    const clientPoint = extractClientPoint(event);
    if (clientPoint) {
      options.setLastMouseClientPoint(clientPoint);
    }

    options.setAttentionFromClientPoint(clientPoint, 0.82, 1600);
    options.setBehaviorState("waiting", 2200);
    options.requestMousePassthrough(false, "model-rightdown", true);
    options.showQuickMenu(event.clientX ?? 0, event.clientY ?? 0);
    options.emitPetEvent("onPetClicked", {
      gesture: "context_menu",
      x: Math.round(event.clientX ?? 0),
      y: Math.round(event.clientY ?? 0),
    });
    options.markActivity("model-right-click-menu");
    event.stopPropagation?.();
    event.preventDefault?.();
  });

  options.canvas?.addEventListener("pointermove", (event: PointerEvent) => {
    const state = options.getState();
    if (state.clickThrough) {
      return;
    }

    if (!state.draggingWindow) {
      return;
    }
    options.handleWindowMouseMove(event as unknown as MouseEvent);
  });

  options.canvas?.addEventListener("pointerup", (event: PointerEvent) => {
    if (options.getState().clickThrough) {
      return;
    }

    options.releasePointerCapture(event.pointerId);
    options.handleWindowMouseUp(event as unknown as MouseEvent);
  });
}
