import { resolveDragEnd, resolveMouseMove } from "./pet-interaction-controller";
import type { DragDeltaResult } from "./pet-interaction-controller";

const DRAG_FAILSAFE_MS = 15000;

interface PetWindowDragControllerOptions {
	markActivity: (reason: string) => void;
	onStalled: () => void;
}

/** Owns window-drag state and lost-pointerup recovery timing. */
export class PetWindowDragController {
	private active = false;
	private hasMoved = false;
	private lastScreen: { x: number; y: number } | null = null;
	private lastClient: { x: number; y: number } | null = null;
	private lastMoveAt = 0;
	private cooldownUntil = 0;
	private failsafeTimer: number | null = null;

	constructor(private readonly options: PetWindowDragControllerOptions) {}

	get isDragging(): boolean { return this.active; }
	setActive(value: boolean): void { this.active = value; }
	get moved(): boolean { return this.hasMoved; }
	set moved(value: boolean) { this.hasMoved = value; }
	get dragLastScreen(): { x: number; y: number } | null { return this.lastScreen; }
	get cooldown(): number { return this.cooldownUntil; }
	set cooldown(value: number) { this.cooldownUntil = value; }

	begin(screen: { x: number; y: number }, client: { x: number; y: number }): void {
		this.active = true;
		this.hasMoved = false;
		this.lastScreen = screen;
		this.lastClient = client;
		this.noteActivity();
	}

	getMove(event: MouseEvent): DragDeltaResult | null {
		return resolveMouseMove({
			isDraggingWindow: this.active,
			dragLastScreen: this.lastScreen,
			dragLastClient: this.lastClient,
		}, event);
	}

	commitMove(delta: DragDeltaResult): boolean {
		const wasMoved = this.hasMoved;
		this.lastScreen = delta.nextScreen;
		this.lastClient = delta.nextClient;
		this.hasMoved ||= Math.abs(delta.deltaX) > 0 || Math.abs(delta.deltaY) > 0;
		return wasMoved;
	}

	finish(now: number): { shouldFinish: boolean; moved: boolean } {
		const moved = this.hasMoved;
		const result = resolveDragEnd(this.active, now);
		if (!result.shouldFinish) return { shouldFinish: false, moved };
		this.clearFailsafe();
		this.active = false;
		this.lastScreen = null;
		this.lastClient = null;
		this.cooldownUntil = result.nextDragCooldownUntil;
		this.hasMoved = result.nextDragMoved;
		this.options.markActivity("window-drag-end");
		return { shouldFinish: true, moved };
	}

	noteActivity(): void {
		this.lastMoveAt = Date.now();
		if (this.failsafeTimer === null) this.scheduleFailsafe();
	}

	clearFailsafe(): void {
		if (this.failsafeTimer === null) return;
		window.clearTimeout(this.failsafeTimer);
		this.failsafeTimer = null;
	}

	private scheduleFailsafe(): void {
		this.failsafeTimer = window.setTimeout(() => {
			this.failsafeTimer = null;
			if (!this.active) return;
			if (Date.now() - this.lastMoveAt < DRAG_FAILSAFE_MS) {
				this.scheduleFailsafe();
				return;
			}
			this.options.onStalled();
		}, DRAG_FAILSAFE_MS);
	}
}
