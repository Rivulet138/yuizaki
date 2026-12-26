/** Retry, timeout, and cancellation lifecycle for pet model loads. */
const MODEL_LOAD_MAX_RETRIES = 3;
const MODEL_LOAD_RETRY_BASE_MS = 250;
// A provider or asset loader that never settles must still reach the existing
// visible retry/terminal path so the pet window cannot look permanently hung.
const MODEL_LOAD_TIMEOUT_MS = 20_000;

type PetModelType = "live2d" | "vrm";

export class PetModelLoadRecovery {
	private currentGeneration = 0;
	private retryTimer: number | null = null;
	private retryResolve: ((shouldContinue: boolean) => void) | null = null;

	constructor(private readonly isDestroyed: () => boolean) {}

	get generation(): number {
		return this.currentGeneration;
	}

	beginGeneration(): number {
		this.cancelRetry();
		this.currentGeneration += 1;
		return this.currentGeneration;
	}

	isCurrent(generation: number): boolean {
		return generation === this.currentGeneration && !this.isDestroyed();
	}

	async loadWithRecovery(
		load: () => Promise<void>,
		generation: number,
		modelType: PetModelType,
		cancelPendingLoad?: () => void,
		onRetry?: (attempt: number, maxRetries: number) => void,
	): Promise<void> {
		let attempt = 0;
		while (true) {
			if (!this.isCurrent(generation)) return;
			try {
				await this.loadWithTimeout(load);
				if (this.isCurrent(generation)) {
					console.info("[PetRenderer] model load recovered", { modelType, attempt });
				}
				return;
			} catch (error) {
				if (!this.isCurrent(generation)) return;
				cancelPendingLoad?.();
				if (attempt >= MODEL_LOAD_MAX_RETRIES) throw error;
				attempt += 1;
				const delayMs = MODEL_LOAD_RETRY_BASE_MS * 2 ** (attempt - 1);
				onRetry?.(attempt, MODEL_LOAD_MAX_RETRIES);
				console.warn("[PetRenderer] model load retry scheduled", {
					modelType,
					attempt,
					maxRetries: MODEL_LOAD_MAX_RETRIES,
					delayMs,
					error: error instanceof Error ? error.message : String(error),
				});
				if (!await this.waitForRetry(delayMs, generation)) return;
			}
		}
	}

	cancelRetry(): void {
		if (this.retryTimer !== null) {
			window.clearTimeout(this.retryTimer);
			this.retryTimer = null;
		}
		const resolve = this.retryResolve;
		this.retryResolve = null;
		resolve?.(false);
	}

	reportTerminal(modelType: PetModelType, modelPath: string, error: unknown): void {
		console.error("[PetRenderer] model load recovery exhausted", {
			modelType,
			modelPath,
			maxRetries: MODEL_LOAD_MAX_RETRIES,
			error: error instanceof Error ? error.message : String(error),
		});
	}

	private async loadWithTimeout(load: () => Promise<void>): Promise<void> {
		let timeoutId: number | null = null;
		try {
			await Promise.race([
				load(),
				new Promise<never>((_, reject) => {
					timeoutId = window.setTimeout(() => reject(new Error("Pet model load timed out")), MODEL_LOAD_TIMEOUT_MS);
				}),
			]);
		} finally {
			if (timeoutId !== null) window.clearTimeout(timeoutId);
		}
	}

	private waitForRetry(delayMs: number, generation: number): Promise<boolean> {
		return new Promise((resolve) => {
			this.retryResolve = resolve;
			this.retryTimer = window.setTimeout(() => {
				this.retryTimer = null;
				this.retryResolve = null;
				resolve(this.isCurrent(generation));
			}, delayMs);
		});
	}
}
