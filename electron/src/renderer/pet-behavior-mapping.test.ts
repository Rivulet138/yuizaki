import { describe, expect, it } from "vitest"
import { mapAvatarBehaviorToPetBehavior } from "./pet-behavior-mapping"

describe("mapAvatarBehaviorToPetBehavior", () => {
	it.each([
		["listen", "focused"],
		["think", "thinking"],
		["speak", "speaking"],
		["backchannel", "curious"],
		["react", "reacting"],
		["idle", "idle"],
	] as const)("maps %s to %s", (source, expected) => {
		expect(mapAvatarBehaviorToPetBehavior(source)).toBe(expected)
	})
})
