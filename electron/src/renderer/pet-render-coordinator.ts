import {
	PetPerformanceController,
	type PetFpsTier,
} from "./pet-performance-controller";
import { resolvePetRenderBudget } from "./pet-render-budget";
import type { PetRuntimeAdapter } from "./runtime/pet-runtime-adapter";

const ACTIVE_FPS = 60;
const IDLE_FPS = 30;
const IDLE_THRESHOLD_MS = 30000;

interface RenderTicker {
	start: () => void;
	stop: () => void;
	maxFPS: number;
	minFPS: number;
}

interface PetRenderCoordinatorOptions {
	hardwareConcurrency: number;
	deviceMemory?: number;
	getTicker: () => RenderTicker | null;
	getVrmRuntime: () => Pick<PetRuntimeAdapter, "setRenderPolicy"> | null;
	isHidden: () => boolean;
	getMetrics: () => { resolution: number; width: number; height: number } | null;
	onIdle: (reason: string) => void;
	debug: (...args: unknown[]) => void;
}

/** Coordinates ticker cadence, embedded visibility and runtime render policy. */
export class PetRenderCoordinator {
	readonly budget: ReturnType<typeof resolvePetRenderBudget>;
	private performance: PetPerformanceController | null = null;
	private currentFpsTier: PetFpsTier = "active";

	constructor(private readonly options: PetRenderCoordinatorOptions) {
		this.budget = resolvePetRenderBudget({
			hardwareConcurrency: options.hardwareConcurrency,
			deviceMemory: options.deviceMemory,
		});
	}

	initialize(ticker: RenderTicker): void {
		this.performance = new PetPerformanceController({
			ticker,
			isHidden: this.options.isHidden,
			onTierChange: (tier, reason) => this.applyFpsTier(tier, reason),
			idleThresholdMs: IDLE_THRESHOLD_MS,
		});
	}

	start(): void { this.performance?.start(); }
	stop(): void { this.performance?.stop(); }
	markActivity(reason: string): void { this.performance?.markActivity(reason); }

	syncVisibility(): void {
		this.performance?.syncVisibility();
		if (this.options.isHidden()) this.options.getTicker()?.stop();
		this.applyRuntimePerformancePolicy();
	}

	applyRuntimePerformancePolicy(): void {
		this.options.getVrmRuntime()?.setRenderPolicy?.({
			targetFps: this.currentFpsTier === "active" ? ACTIVE_FPS : IDLE_FPS,
			paused: this.options.isHidden(),
		});
	}

	reportMetrics(reason: string): void {
		const metrics = this.options.getMetrics();
		if (!metrics) return;
		this.options.debug("[PetRenderer][perf] metrics", {
			reason,
			dprCap: this.budget.dprCap,
			antialias: this.budget.antialias,
			powerPreference: this.budget.powerPreference,
			resolution: metrics.resolution,
			renderWidth: metrics.width,
			renderHeight: metrics.height,
		});
	}

	private applyFpsTier(tier: PetFpsTier, reason: string): void {
		const ticker = this.options.getTicker();
		if (!ticker) return;
		this.currentFpsTier = tier;
		const targetFps = tier === "active" ? ACTIVE_FPS : IDLE_FPS;
		ticker.maxFPS = targetFps;
		ticker.minFPS = Math.min(targetFps, IDLE_FPS);
		this.applyRuntimePerformancePolicy();
		if (tier === "idle") this.options.onIdle(reason);
		this.options.debug("[PetRenderer][perf] fps-tier switched", {
			tier,
			fps: targetFps,
			reason,
		});
	}
}
