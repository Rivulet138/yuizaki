import type { PetPlacement } from "../shared/pet-control";
import {
  resolveContextMenu,
  resolveMouseDown,
  resolveMouseLeave,
  resolveMouseUp,
  resolveWheel,
} from "./pet-interaction-controller";
import type { PetQuickMenuController } from "./pet-quick-menu-controller";
import type { PetWindowDragController } from "./pet-window-drag-controller";
import type { PointerMoveCoalescer } from "./pet-pointer-coalescer";
import { clampVisualAnchorToViewport } from "./pet-renderer-transform";
import type { VisualBounds } from "./pet-renderer-transform";

const HOVER_HYSTERESIS_PX = 14;
const MIN_SCALE = 0.2;
const MAX_SCALE = 3;
const BROWSER_MAX_SCALE = 0.8;

type Point = { x: number; y: number };

type InteractionConfig = {
  clickThrough: boolean;
  locked: boolean;
  scale: number;
  positionX: number | null;
  positionY: number | null;
  placement: PetPlacement;
};

export interface PetRendererWindowInteractionState {
  config: InteractionConfig;
  browserMode: boolean;
  interactMode: boolean;
  isDraggingWindow: boolean;
  dragMoved: boolean;
  mouseDownOnModel: boolean;
  modelHovering: boolean;
  lastMouseClientPoint: Point | null;
}

export interface PetRendererWindowInteractionDeps {
  getState: () => PetRendererWindowInteractionState;
  setState: (patch: Partial<PetRendererWindowInteractionState>) => void;
  getCanvasPointFromClient: (clientX: number, clientY: number) => Point | null;
  isPointInsideInteractionArea: (
    x: number,
    y: number,
    buffer?: number,
  ) => boolean;
  getLive2DVisualBounds: () => VisualBounds;
  getViewportSize: () => { width: number; height: number };
  getCanvas: () => HTMLCanvasElement | null;
  getQuickMenu: () => PetQuickMenuController;
  getWindowDrag: () => PetWindowDragController;
  getHoverMoveCoalescer: () => PointerMoveCoalescer;
  finishWindowDrag: () => void;
  requestMousePassthrough: (
    ignore: boolean,
    reason: string,
    immediate?: boolean,
    force?: boolean,
  ) => void;
  updateCursor: (hoveringModel: boolean) => void;
  syncMouseCaptureFromPoint: (
    clientX: number,
    clientY: number,
    reason: string,
  ) => void;
  syncMouseCaptureFromLastPoint: (reason: string, immediate?: boolean) => void;
  setAttentionFromClientPoint: (
    point: Point | null,
    strength: number,
    durationMs: number,
  ) => void;
  setBehaviorState: (state: string, durationMs: number) => void;
  setScale: (scale: number, report?: boolean) => void;
  reportState: (force?: boolean) => void;
  applyModelTransform: () => void;
  schedulePersistScale: () => void;
  schedulePersistPosition: () => void;
  markActivity: (reason: string) => void;
  triggerModelClick: () => void;
  showQuickMenu: (clientX: number, clientY: number) => void;
  hideQuickMenu: () => void;
  clearLongPressTimer: () => void;
  cancelLongPressWhenMoved: (clientPoint: Point) => void;
  consumeLongPressMenuOpen: () => boolean;
  emitPetEvent: (event: string, payload: Record<string, unknown>) => void;
  savePosition: (x: number, y: number) => void;
}

export class PetRendererWindowInteraction {
  constructor(private readonly deps: PetRendererWindowInteractionDeps) {}

  readonly handleWindowMouseDown = (event: MouseEvent): void => {
    const quickMenu = this.deps.getQuickMenu();
    if (quickMenu.isOpen) {
      if (quickMenu.contains(event.target)) {
        event.stopPropagation();
        return;
      }
      // An outside press dismisses the menu only. Do not let the same event
      // become a model drag while the click-through restore is in flight.
      this.deps.hideQuickMenu();
      return;
    }
    this.deps.hideQuickMenu();

    const state = this.deps.getState();
    if (state.config.clickThrough) {
      return;
    }

    const down = resolveMouseDown({
      button: event.button,
      clientX: event.clientX,
      clientY: event.clientY,
    });

    if (down.shouldIgnore) {
      return;
    }

    this.deps.setState({
      lastMouseClientPoint: down.nextMousePoint,
      dragMoved: down.nextDragMoved,
      mouseDownOnModel: down.nextMouseDownOnModel,
    });
  };

  readonly handleWindowMouseMove = (event: MouseEvent): void => {
    const state = this.deps.getState();
    if (state.config.clickThrough) {
      return;
    }

    const point = { x: event.clientX, y: event.clientY };
    this.deps.setState({ lastMouseClientPoint: point });
    this.deps.cancelLongPressWhenMoved(point);

    const windowDrag = this.deps.getWindowDrag();
    if (
      state.isDraggingWindow &&
      windowDrag.dragLastScreen &&
      !state.config.locked
    ) {
      this.deps.setAttentionFromClientPoint(point, 0.24, 520);
      const dragDelta = windowDrag.getMove(event);

      if (dragDelta) {
        const wasMoved = windowDrag.moved;
        const visualBounds = this.deps.getLive2DVisualBounds();
        const currentAnchor = {
          x:
            typeof state.config.positionX === "number"
              ? state.config.positionX
              : visualBounds.x + visualBounds.width / 2,
          y:
            typeof state.config.positionY === "number"
              ? state.config.positionY
              : visualBounds.y + visualBounds.height,
        };
        const nextAnchor = clampVisualAnchorToViewport({
          candidateX: currentAnchor.x + dragDelta.deltaX,
          candidateY: currentAnchor.y + dragDelta.deltaY,
          visualWidth: visualBounds.width,
          visualHeight: visualBounds.height,
          viewportWidth: this.deps.getViewportSize().width,
          viewportHeight: this.deps.getViewportSize().height,
        });
        state.config.positionX = nextAnchor.x;
        state.config.positionY = nextAnchor.y;
        state.config.placement = "free";
        this.deps.applyModelTransform();
        this.deps.schedulePersistPosition();
        windowDrag.commitMove(dragDelta);
        if (!wasMoved) {
          this.deps.setBehaviorState("focused", 1100);
          this.deps.emitPetEvent("onPetDragged", {
            phase: "start",
            x: Math.round(state.config.positionX ?? 0),
            y: Math.round(state.config.positionY ?? 0),
          });
        }
      }

      windowDrag.noteActivity();
      this.deps.markActivity("window-drag");
      return;
    }

    this.deps.getHoverMoveCoalescer().submit(point);
  };

  processHoverMouseMove(point: Point): void {
    const state = this.deps.getState();
    if (state.config.clickThrough || state.isDraggingWindow) return;

    this.deps.setState({ lastMouseClientPoint: point });
    this.deps.syncMouseCaptureFromPoint(point.x, point.y, "mousemove");
    this.deps.setAttentionFromClientPoint(
      point,
      state.modelHovering ? 0.56 : 0.38,
      820,
    );
    this.deps.markActivity("pointer-attention");
  }

  readonly handleWindowMouseUp = (event: MouseEvent): void => {
    const state = this.deps.getState();
    const moved = state.dragMoved;
    const wasDraggingWindow = state.isDraggingWindow;
    const menuWasOpened = this.deps.consumeLongPressMenuOpen();

    if (state.isDraggingWindow) {
      this.deps.finishWindowDrag();
      if (
        typeof state.config.positionX === "number" &&
        typeof state.config.positionY === "number"
      ) {
        this.deps.savePosition(state.config.positionX, state.config.positionY);
      }
    }
    if (wasDraggingWindow && moved) {
      this.deps.setBehaviorState("reacting", 1100);
      this.deps.emitPetEvent("onPetDragged", {
        phase: "end",
        x: Math.round(state.config.positionX ?? 0),
        y: Math.round(state.config.positionY ?? 0),
      });
    }

    const clickAllowed = resolveMouseUp({
      button: event.button,
      mouseDownOnModel: state.mouseDownOnModel,
      moved,
      isDraggingWindow: wasDraggingWindow,
    });

    this.deps.setState({ mouseDownOnModel: false, dragMoved: false });

    if (clickAllowed && !menuWasOpened) {
      this.deps.setAttentionFromClientPoint(
        state.lastMouseClientPoint,
        0.72,
        1200,
      );
      this.deps.triggerModelClick();
    }

    this.deps.syncMouseCaptureFromLastPoint("mouseup");
  };

  readonly handleWindowPointerCancel = (event: PointerEvent): void => {
    if (event.pointerId >= 0) {
      this.deps.getCanvas()?.releasePointerCapture?.(event.pointerId);
    }
    this.deps.clearLongPressTimer();
    if (this.deps.getState().isDraggingWindow) {
      this.deps.finishWindowDrag();
    }
    this.deps.setState({
      mouseDownOnModel: false,
      dragMoved: false,
      modelHovering: false,
    });
    this.deps.syncMouseCaptureFromLastPoint("pointer-cancel", true);
    this.deps.updateCursor(false);
  };

  readonly handleWindowMouseLeave = (): void => {
    this.deps.getHoverMoveCoalescer().cancel();
    this.deps.setState({ lastMouseClientPoint: null, modelHovering: false });
    this.deps.clearLongPressTimer();

    if (
      !resolveMouseLeave({
        isDraggingWindow: this.deps.getState().isDraggingWindow,
      })
    ) {
      return;
    }

    this.deps.requestMousePassthrough(true, "mouse-leave", true, true);
    this.deps.updateCursor(false);
  };

  readonly handleWindowBlur = (): void => {
    this.deps.getHoverMoveCoalescer().cancel();
    this.deps.clearLongPressTimer();
    if (this.deps.getState().isDraggingWindow) {
      this.deps.finishWindowDrag();
    }
    this.deps.setState({
      mouseDownOnModel: false,
      dragMoved: false,
      modelHovering: false,
      lastMouseClientPoint: null,
    });
    this.deps.syncMouseCaptureFromLastPoint("window-blur", true);
    // A blur can land mid-gesture (alt-tab or a lost pointerup) while the
    // window still captures the work area; re-assert the intended state so a
    // stale capture cannot keep swallowing desktop mouse input.
    this.deps.requestMousePassthrough(
      !this.deps.getState().interactMode,
      "window-blur-recover",
      true,
      true,
    );
    this.deps.updateCursor(false);
  };

  readonly handleWindowContextMenu = (event: MouseEvent): void => {
    const point = this.deps.getCanvasPointFromClient(
      event.clientX,
      event.clientY,
    );
    const shouldHandle = resolveContextMenu({
      hasPoint: Boolean(point),
      insideInteractionArea: point
        ? this.deps.isPointInsideInteractionArea(point.x, point.y)
        : false,
    });

    if (!shouldHandle) {
      return;
    }

    event.preventDefault();
    this.deps.setBehaviorState("waiting", 2200);
    this.deps.showQuickMenu(event.clientX, event.clientY);
    this.deps.emitPetEvent("onPetClicked", {
      gesture: "context_menu",
      x: Math.round(event.clientX),
      y: Math.round(event.clientY),
    });
    this.deps.markActivity("model-right-click");
  };

  readonly handleWindowWheel = (event: WheelEvent): void => {
    const state = this.deps.getState();
    if (state.config.clickThrough || state.config.locked) {
      return;
    }

    const point = this.deps.getCanvasPointFromClient(
      event.clientX,
      event.clientY,
    );
    const wheel = resolveWheel({
      isDraggingWindow: state.isDraggingWindow,
      buttons: event.buttons,
      hasPoint: Boolean(point),
      insideInteractionArea: point
        ? this.deps.isPointInsideInteractionArea(
            point.x,
            point.y,
            HOVER_HYSTERESIS_PX,
          )
        : false,
      currentScale: state.config.scale,
      minScale: MIN_SCALE,
      maxScale: state.browserMode ? BROWSER_MAX_SCALE : MAX_SCALE,
      deltaY: event.deltaY,
    });

    if (wheel.shouldPreventDefault) {
      event.preventDefault();
    }

    if (wheel.shouldIgnore) {
      return;
    }

    this.deps.setScale(wheel.nextScale, false);
    this.deps.reportState(true);
    this.deps.schedulePersistScale();
    this.deps.syncMouseCaptureFromPoint(event.clientX, event.clientY, "wheel");
    this.deps.setAttentionFromClientPoint(
      { x: event.clientX, y: event.clientY },
      0.54,
      900,
    );
    this.deps.markActivity("wheel-scale");
  };
}
