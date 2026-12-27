import { describe, expect, it, vi } from "vitest";
import {
	setupPetRendererModelInteractivity,
	type PetRendererModelInteractivityOptions,
} from "./pet-renderer-model-interactivity";

function createOptions(canvas: EventTarget): PetRendererModelInteractivityOptions {
	return {
		canvas: canvas as HTMLCanvasElement,
		getState: () => ({
			clickThrough: false,
			interactMode: false,
			locked: false,
			draggingWindow: true,
		}),
		getCanvasPointFromClient: vi.fn((x, y) => ({ x, y })),
		isPointInsideInteractionArea: vi.fn(() => true),
		setLastMouseClientPoint: vi.fn(),
		setMouseDownOnModel: vi.fn(),
		setDragMoved: vi.fn(),
		setModelHovering: vi.fn(),
		setAttentionFromClientPoint: vi.fn(),
		setBehaviorState: vi.fn(),
		scheduleLongPressMenu: vi.fn(),
		clearLongPressTimer: vi.fn(),
		markActivity: vi.fn(),
		requestMousePassthrough: vi.fn(),
		beginWindowDrag: vi.fn(),
		setPointerCapture: vi.fn(),
		releasePointerCapture: vi.fn(),
		updateCursor: vi.fn(),
		handleWindowMouseMove: vi.fn(),
		handleWindowMouseUp: vi.fn(),
		showQuickMenu: vi.fn(),
		emitPetEvent: vi.fn(),
	};
}

describe("PetRenderer model interactivity listeners", () => {
	it("handles a hit-tested context menu event", () => {
		const canvas = new EventTarget();
		const options = createOptions(canvas);
		setupPetRendererModelInteractivity(options);
		const event = Object.assign(new Event("contextmenu", { cancelable: true }), {
			clientX: 12,
			clientY: 34,
		});

		canvas.dispatchEvent(event);

		expect(options.isPointInsideInteractionArea).toHaveBeenCalledWith(12, 34, 4);
		expect(options.showQuickMenu).toHaveBeenCalledWith(12, 34);
		expect(options.emitPetEvent).toHaveBeenCalledWith("onPetClicked", {
			gesture: "context_menu",
			x: 12,
			y: 34,
		});
		expect(event.defaultPrevented).toBe(true);
	});

	it("forwards pointermove while a window drag is active", () => {
		const canvas = new EventTarget();
		const options = createOptions(canvas);
		setupPetRendererModelInteractivity(options);
		const event = new Event("pointermove");

		canvas.dispatchEvent(event);

		expect(options.handleWindowMouseMove).toHaveBeenCalledWith(event);
	});

	it("releases pointer capture and forwards pointerup", () => {
		const canvas = new EventTarget();
		const options = createOptions(canvas);
		setupPetRendererModelInteractivity(options);
		const event = Object.assign(new Event("pointerup"), { pointerId: 7 });

		canvas.dispatchEvent(event);

		expect(options.releasePointerCapture).toHaveBeenCalledWith(7);
		expect(options.handleWindowMouseUp).toHaveBeenCalledWith(event);
	});
});
