interface PetPlacementPersistenceOptions {
	getScale: () => number;
	getPosition: () => { x: number; y: number } | null;
	saveScale: (scale: number) => void;
	savePosition: (x: number, y: number) => void;
	delayMs?: number;
}

export class PetPlacementPersistence {
	private scaleTimer: number | null = null;
	private positionTimer: number | null = null;
	private readonly delayMs: number;

	constructor(private readonly options: PetPlacementPersistenceOptions) {
		this.delayMs = options.delayMs ?? 180;
	}

	scheduleScale(): void {
		this.clearScaleTimer();
		this.scaleTimer = window.setTimeout(() => {
			this.scaleTimer = null;
			this.options.saveScale(this.options.getScale());
		}, this.delayMs);
	}

	schedulePosition(): void {
		this.clearPositionTimer();
		if (!this.options.getPosition()) return;
		this.positionTimer = window.setTimeout(() => {
			this.positionTimer = null;
			const position = this.options.getPosition();
			if (position) this.options.savePosition(position.x, position.y);
		}, this.delayMs);
	}

	destroy(): void {
		this.clearScaleTimer();
		this.clearPositionTimer();
	}

	private clearScaleTimer(): void {
		if (this.scaleTimer === null) return;
		window.clearTimeout(this.scaleTimer);
		this.scaleTimer = null;
	}

	private clearPositionTimer(): void {
		if (this.positionTimer === null) return;
		window.clearTimeout(this.positionTimer);
		this.positionTimer = null;
	}
}
