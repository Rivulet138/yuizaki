import {
	resolveCursor,
	resolveMouseCapture,
	resolvePassthroughStrategy,
} from "./pet-interaction-execution";
import { resolveInteractionMode } from "./pet-interaction-mode";

interface PetMouseCaptureContext {
	clickThrough: boolean;
	locked: boolean;
	isDraggingWindow: boolean;
	interactMode: boolean;
	modelHovering: boolean;
	dragCooldownUntil: number;
	lastMouseClientPoint: { x: number; y: number } | null;
	canvas: HTMLCanvasElement | null;
}

interface PetMouseCaptureControllerOptions {
	getContext: () => PetMouseCaptureContext;
	setModelHovering: (hovering: boolean) => void;
	getCanvasPointFromClient: (x: number, y: number) => { x: number; y: number } | null;
	isPointInsideInteractionArea: (x: number, y: number, buffer: number) => boolean;
}

const PASSTHROUGH_MIN_SWITCH_MS = 140;
const HOVER_HYSTERESIS_PX = 14;

export class PetMouseCaptureController {
	private mousePassthrough = true;
	private lastPassthroughSwitchAt = 0;
	private passthroughTimer: number | null = null;

	constructor(private readonly options: PetMouseCaptureControllerOptions) {}

	requestMousePassthrough(
		ignore: boolean,
		_reason: string,
		immediate = false,
		force = false,
	): void {
		const context = this.options.getContext();
		if (context.clickThrough) {
			ignore = true;
		}

		if (force) {
			// Recovery path: a lost pointerup or an aborted gesture can leave the
			// main process and this renderer disagreeing about the passthrough
			// state, and the throttle below would then keep the window swallowing
			// desktop mouse input. Re-assert the state on both sides instead of
			// trusting the cached values.
			this.clearPassthroughTimer();
			this.mousePassthrough = ignore;
			this.lastPassthroughSwitchAt = Date.now();
			window.live2dApi?.pet.setMouseIgnore(ignore, ignore, true);
			return;
		}

		const strategy = resolvePassthroughStrategy({
			now: Date.now(),
			dragCooldownUntil: context.dragCooldownUntil,
			mousePassthrough: this.mousePassthrough,
			lastPassthroughSwitchAt: this.lastPassthroughSwitchAt,
			minSwitchMs: PASSTHROUGH_MIN_SWITCH_MS,
			immediate,
			ignore,
		});

		if (strategy.shouldSkip) {
			return;
		}

		const apply = () => {
			this.mousePassthrough = ignore;
			this.lastPassthroughSwitchAt = Date.now();
			window.live2dApi?.pet.setMouseIgnore(ignore, ignore);
		};

		this.clearPassthroughTimer();

		if (strategy.shouldApplyImmediately) {
			apply();
			return;
		}

		this.passthroughTimer = window.setTimeout(() => {
			this.passthroughTimer = null;
			apply();
		}, strategy.delayMs);
	}

	private clearPassthroughTimer(): void {
		if (this.passthroughTimer !== null) {
			window.clearTimeout(this.passthroughTimer);
			this.passthroughTimer = null;
		}
	}

	syncMouseCaptureFromPoint(
		clientX: number,
		clientY: number,
		reason: string,
	): void {
		const context = this.options.getContext();
		if (context.clickThrough) {
			this.options.setModelHovering(false);
			this.requestMousePassthrough(true, reason, true);
			this.updateCursor(false);
			return;
		}

		const point = this.options.getCanvasPointFromClient(clientX, clientY);
		if (!point) {
			return;
		}

		const buffer = this.mousePassthrough
			? 0
			: Math.round(HOVER_HYSTERESIS_PX * 0.5);
		const hovering = this.options.isPointInsideInteractionArea(
			point.x,
			point.y,
			buffer,
		);
		this.applyMouseCaptureDecision(hovering, reason);
	}

	private applyMouseCaptureDecision(
		hovering: boolean,
		reason: string,
		immediate = false,
	): void {
		const context = this.options.getContext();
		const capture = resolveMouseCapture({
			hasPoint: true,
			isDraggingWindow: context.isDraggingWindow,
			mousePassthrough: this.mousePassthrough,
			hoverHysteresisPx: HOVER_HYSTERESIS_PX,
			hoveringInteractionArea: hovering,
		});

		const interaction = resolveInteractionMode({
			locked: context.locked,
			isDraggingWindow: context.isDraggingWindow,
			hoveringInteractionArea: hovering,
			interactMode: context.interactMode,
		});

		this.options.setModelHovering(hovering);
		this.requestMousePassthrough(
			interaction.shouldIgnoreMouse,
			reason,
			immediate || capture.forceCapture,
		);
		this.updateCursor(interaction.cursor !== "default");
	}

	syncMouseCaptureFromLastPoint(
		reason: string,
		immediate = false,
	): void {
		const context = this.options.getContext();
		if (!context.lastMouseClientPoint) {
			if (!context.isDraggingWindow) {
				this.requestMousePassthrough(!context.interactMode, reason, immediate);
			}
			this.updateCursor(false);
			return;
		}

		this.syncMouseCaptureFromPoint(
			context.lastMouseClientPoint.x,
			context.lastMouseClientPoint.y,
			reason,
		);
	}

	updateCursor(hoveringModel: boolean): void {
		const context = this.options.getContext();
		if (!context.canvas) {
			return;
		}

		context.canvas.style.cursor = resolveCursor({
			hasCanvas: Boolean(context.canvas),
			isDraggingWindow: context.isDraggingWindow,
			hoveringModel,
			modelHovering: context.modelHovering,
			interactMode: context.interactMode,
			locked: context.locked,
		});
	}

	destroy(): void {
		this.clearPassthroughTimer();
	}
}
