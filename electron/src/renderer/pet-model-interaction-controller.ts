import type {
	AvatarManifest, PetCompanionIdleProfile, PetControlDirective,
	PetExpressionMixPayload, PetLipSyncLevelPayload, PetLipSyncLevelSource,
	PetLipSyncVisemePayload, PetResolvedEmotionTrigger,
} from "../shared/pet-control";
import type { AvatarAction } from "../shared/avatar-command";
import type { DesktopPetEventName } from "../shared/plugin";
import { validatePetControlDirective } from "../shared/pet-control-validator";
import { clamp } from "./pet-interaction-utils";
import type { PetEmbodimentBehavior, PetEmbodimentCoordinator } from "./pet-embodiment-coordinator";
import type { Live2DAttentionTarget, Live2DBehaviorState } from "./runtime/live2d-behavior-controller";
import type { Live2DRuntimeAdapter } from "./runtime/live2d-runtime-adapter";
import { resolveLive2DMotionGroups } from "./runtime/live2d-motion-groups";
import type { PetRuntimeAdapter } from "./runtime/pet-runtime-adapter";

type VrmInteractionRuntime = Pick<
	PetRuntimeAdapter,
	"executeAvatarAction" | "setCompanionIdleProfile" | "setLipSyncLevel"
> & {
	setAttentionTarget?: (target: Live2DAttentionTarget) => void;
	setLipSyncViseme?: (viseme: PetLipSyncVisemePayload["viseme"], weight: number, active: boolean) => void;
};

interface PetModelInteractionOptions {
	getConfig: () => { modelType: "live2d" | "vrm"; modelManifest: AvatarManifest | null };
	getLive2DRuntime: () => Live2DRuntimeAdapter | null;
	getVrmRuntime: () => VrmInteractionRuntime | null;
	getViewportSize: () => { width: number; height: number };
	embodiment: PetEmbodimentCoordinator;
	emitPetEvent: (event: DesktopPetEventName, payload: Record<string, unknown>) => void;
	markActivity: (reason: string) => void;
}

/** Runtime-facing avatar interactions and speech-source ownership. */
export class PetModelInteractionController {
	companionIdleProfile: PetCompanionIdleProfile = {};
	private externalLipSyncSource: PetLipSyncLevelSource | null = null;

	constructor(private readonly options: PetModelInteractionOptions) {}

	playMotion(group: string, index = 0): void {
		if (this.options.getConfig().modelType !== "live2d") {
			return;
		}

		this.options.getLive2DRuntime()?.triggerMotion?.(group, index);
		this.options.markActivity(`motion:${group}`);
	}

	playRandomMotion(): void {
		if (this.options.getConfig().modelType !== "live2d") {
			return;
		}

		this.options.getLive2DRuntime()?.triggerRandomMotion?.();
		const groups = resolveLive2DMotionGroups(this.options.getConfig().modelManifest);
		const group = groups[Math.floor(Math.random() * groups.length)] ?? "Idle";
		this.options.markActivity(`motion:${group}`);
	}

	setExpression(name: string): void {
		if (this.options.getConfig().modelType !== "live2d") {
			return;
		}

		this.options.getLive2DRuntime()?.triggerExpression?.(name);
		this.options.markActivity(`expression:${name}`);
	}

	setExpressionMix(payload: PetExpressionMixPayload): void {
		this.applyPetControlDirective({
			expressionMix: payload.expressions ?? [],
			parameterOverrides: payload.parameterOverrides ?? [],
			...(payload.motion ? { motion: payload.motion } : {}),
			intensity: payload.intensity ?? 1,
			durationMs: payload.durationMs ?? 1800,
		});
	}

	applyPetControlDirective(directive: PetControlDirective): void {
		if (this.options.getConfig().modelType !== "live2d") {
			return;
		}

		const normalizedDirective = this.options.getConfig().modelManifest
			? this.normalizePetControlDirective(directive)
			: directive;

		if (normalizedDirective.motion) {
			this.options.getLive2DRuntime()?.triggerMotion?.(
				normalizedDirective.motion.group,
				normalizedDirective.motion.index,
			);
		}

		const normalizedPayload: PetExpressionMixPayload = {
			expressions: normalizedDirective.expressionMix,
			parameterOverrides: normalizedDirective.parameterOverrides,
			intensity: normalizedDirective.intensity,
			durationMs: normalizedDirective.durationMs,
		};
		this.options.getLive2DRuntime()?.triggerExpressionMix?.(normalizedPayload);
		this.options.markActivity("pet-control-directive");
	}

	private normalizePetControlDirective(
		directive: PetControlDirective,
	): PetControlDirective {
		if (!this.options.getConfig().modelManifest) {
			return directive;
		}
		const manifest = this.options.getConfig().modelManifest;
		if (!manifest) {
			return directive;
		}
		const validation = validatePetControlDirective(directive, manifest);
		if (!validation.valid || validation.warnings.length > 0) {
			console.debug("[PetRenderer] pet_control validation", {
				errors: validation.errors,
				warnings: validation.warnings,
				fallbackExpression: validation.fallbackExpression,
			});
		}
		return validation.directive;
	}

	triggerEmotion(trigger: PetResolvedEmotionTrigger): void {
		if (this.options.getConfig().modelType === "live2d") {
			this.options.getLive2DRuntime()?.triggerEmotion(trigger);
		}
	}

	setBehaviorState(state: Live2DBehaviorState, durationMs = 0): void {
		this.options.embodiment.requestBehavior(state, durationMs);
		this.options.emitPetEvent("onEmotionChanged", {
			state,
			durationMs,
			source: "renderer",
		});
	}

	applyResolvedBehavior(state: PetEmbodimentBehavior): void {
		if (this.options.getConfig().modelType === "live2d") {
			this.options.getLive2DRuntime()?.setBehaviorState(state);
			return;
		}
		let behavior: Extract<AvatarAction, { type: "behavior" }>['behavior'];
		switch (state) {
			case "speaking":
				behavior = "speak";
				break;
			case "thinking":
			case "focused":
				behavior = "think";
				break;
			case "reacting":
			case "interrupted":
				behavior = "react";
				break;
			case "curious":
				behavior = "backchannel";
				break;
			case "waiting":
				behavior = "listen";
				break;
			default:
				behavior = "idle";
		}
		this.options.getVrmRuntime()?.executeAvatarAction({ type: "behavior", behavior });
	}

	setCompanionIdleProfile(profile: PetCompanionIdleProfile): void {
		this.companionIdleProfile = { ...profile };
		this.options.getLive2DRuntime()?.setCompanionIdleProfile(profile);
		this.options.getVrmRuntime()?.setCompanionIdleProfile?.(profile);
	}

	setAttentionFromClientPoint(
		clientPoint: { x: number; y: number } | null,
		strength: number,
		durationMs: number,
	): void {
		if (!clientPoint) {
			return;
		}

		const { width, height } = this.options.getViewportSize();
		const target: Live2DAttentionTarget = {
			x: clamp((clientPoint.x / width) * 2 - 1, -1, 1),
			y: clamp(1 - (clientPoint.y / height) * 2, -1, 1),
			strength: clamp(strength, 0, 1),
			durationMs,
		};
		this.options.getLive2DRuntime()?.setAttentionTarget?.(target);
		this.options.getVrmRuntime()?.setAttentionTarget?.(target);
	}

	async startLipSync(audioUrl: string, requestId?: string): Promise<void> {
		if (this.options.getConfig().modelType !== "live2d" || !audioUrl.trim()) {
			if (requestId) {
				window.live2dApi?.pet.reportLipSyncReady?.({ requestId, ready: false });
			}
			return;
		}
		let readyReported = false;
		let speechStarted = false;
		const announceSpeechStart = () => {
			if (speechStarted) return;
			speechStarted = true;
			this.options.emitPetEvent("onSpeechStart", { audioUrl });
			this.options.markActivity("tts-lipsync-start");
		};
		const reportReady = (ready: boolean) => {
			if (!requestId || readyReported) return;
			readyReported = true;
			window.live2dApi?.pet.reportLipSyncReady?.({ requestId, ready });
		};
		const runtime = this.options.getLive2DRuntime();
		if (!runtime) {
			reportReady(false);
			return;
		}
		// Speech start is the request boundary. The analyzer may still be
		// loading/resuming, but the panel must be able to align its audio clock
		// without waiting for an HTMLAudioElement promise to settle.
		announceSpeechStart();
		this.options.embodiment.requestBehavior("speaking");
		try {
			await runtime.startLipSync(audioUrl, () => reportReady(true));
		} finally {
			// A failed or interrupted analyzer still needs to release the main
			// process waiter; the request boundary was already announced above.
			reportReady(true);
		}
	}

	stopLipSync(options: { interrupted?: boolean } = {}): void {
		this.options.getLive2DRuntime()?.stopLipSync();
		this.options.embodiment.clearBehavior("speaking");
		this.setBehaviorState(options.interrupted ? "interrupted" : "waiting", 900);
		this.options.emitPetEvent("onSpeechEnd", {
			interrupted: options.interrupted === true,
		});
		this.options.markActivity("tts-lipsync-stop");
	}

	setExternalLipSync(payload: PetLipSyncLevelPayload): void {
		const active = payload.active === true;
		const level = active ? clamp(Number(payload.level) || 0, 0, 1) : 0;
		if (
			!active &&
			this.externalLipSyncSource !== null &&
			this.externalLipSyncSource !== payload.source
		) {
			return;
		}

		this.options.getLive2DRuntime()?.setLipSyncLevel?.(level, active);
		this.options.getVrmRuntime()?.setLipSyncLevel?.(level, active);
		if (active) {
			this.options.embodiment.requestBehavior("speaking");
		} else {
			this.options.embodiment.clearBehavior("speaking");
		}

		if (active && this.externalLipSyncSource !== payload.source) {
			if (this.externalLipSyncSource !== null) {
				this.options.emitPetEvent("onSpeechEnd", {
					interrupted: true,
					source: this.externalLipSyncSource,
				});
			}
			this.externalLipSyncSource = payload.source;
			this.options.emitPetEvent("onSpeechStart", { source: payload.source });
			this.options.markActivity(`${payload.source}-lipsync-start`);
		} else if (!active && this.externalLipSyncSource === payload.source) {
			this.externalLipSyncSource = null;
			this.options.emitPetEvent("onSpeechEnd", {
				interrupted: false,
				source: payload.source,
			});
			this.options.markActivity(`${payload.source}-lipsync-stop`);
		}
	}

	setExternalViseme(payload: PetLipSyncVisemePayload): void {
		if (payload.active) {
			this.options.embodiment.beginTransient("viseme");
		} else {
			this.options.embodiment.endTransient("viseme");
		}
		this.options.getVrmRuntime()?.setLipSyncViseme?.(
			payload.viseme,
			clamp(Number(payload.weight) || 0, 0, 1),
			payload.active === true,
		);
		this.options.getLive2DRuntime()?.setLipSyncViseme?.(
			payload.viseme,
			clamp(Number(payload.weight) || 0, 0, 1),
			payload.active === true,
		);
	}

}
