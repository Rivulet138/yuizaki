import type { AvatarAction } from "../shared/avatar-command"
import type { PetEmbodimentBehavior } from "./pet-embodiment-coordinator"

export const mapAvatarBehaviorToPetBehavior = (
	behavior: Extract<AvatarAction, { type: "behavior" }>["behavior"],
): PetEmbodimentBehavior => {
	switch (behavior) {
		case "listen":
			return "focused"
		case "think":
			return "thinking"
		case "speak":
			return "speaking"
		case "backchannel":
			return "curious"
		case "react":
			return "reacting"
		case "idle":
			return "idle"
	}
}
