const DOUBLE_CLICK_INTERVAL_MS = 280;
const LONG_PRESS_MENU_MS = 560;
const LONG_PRESS_MOVE_CANCEL_PX = 10;

export interface PetGesturePoint {
	x: number;
	y: number;
}

/** Owns click and long-press timing while leaving pet behavior to the renderer. */
export class PetGestureController {
	private lastClickAt = 0;
	private singleClickTimer: number | null = null;
	private longPressTimer: number | null = null;
	private longPressOrigin: PetGesturePoint | null = null;
	private longPressMenuOpen = false;

	registerModelClick(onSingleClick: () => void, onDoubleClick: () => void): void {
		const now = Date.now();
		if (now - this.lastClickAt <= DOUBLE_CLICK_INTERVAL_MS) {
			this.clearSingleClickTimer();
			this.lastClickAt = 0;
			onDoubleClick();
			return;
		}

		this.lastClickAt = now;
		this.clearSingleClickTimer();
		this.singleClickTimer = window.setTimeout(() => {
			this.singleClickTimer = null;
			onSingleClick();
		}, DOUBLE_CLICK_INTERVAL_MS + 24);
	}

	scheduleLongPress(
		clientPoint: PetGesturePoint,
		canOpen: () => boolean,
		onLongPress: (point: PetGesturePoint) => void,
	): void {
		this.clearLongPressTimer();
		this.longPressMenuOpen = false;
		this.longPressOrigin = clientPoint;
		this.longPressTimer = window.setTimeout(() => {
			this.longPressTimer = null;
			if (!this.longPressOrigin || !canOpen()) return;
			this.longPressMenuOpen = true;
			onLongPress(clientPoint);
		}, LONG_PRESS_MENU_MS);
	}

	cancelLongPressWhenMoved(clientPoint: PetGesturePoint): void {
		if (!this.longPressOrigin) return;
		const deltaX = clientPoint.x - this.longPressOrigin.x;
		const deltaY = clientPoint.y - this.longPressOrigin.y;
		if (Math.hypot(deltaX, deltaY) >= LONG_PRESS_MOVE_CANCEL_PX) {
			this.clearLongPressTimer();
		}
	}

	clearLongPressTimer(): void {
		if (this.longPressTimer !== null) {
			window.clearTimeout(this.longPressTimer);
			this.longPressTimer = null;
		}
		this.longPressOrigin = null;
	}

	consumeLongPressMenuOpen(): boolean {
		const wasOpen = this.longPressMenuOpen;
		this.clearLongPressTimer();
		this.longPressMenuOpen = false;
		return wasOpen;
	}

	destroy(): void {
		this.clearSingleClickTimer();
		this.clearLongPressTimer();
		this.longPressMenuOpen = false;
	}

	private clearSingleClickTimer(): void {
		if (this.singleClickTimer !== null) {
			window.clearTimeout(this.singleClickTimer);
			this.singleClickTimer = null;
		}
	}
}
