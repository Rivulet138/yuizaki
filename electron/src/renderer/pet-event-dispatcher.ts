import type { DesktopPetEventName, DesktopPetEventRecord } from "../shared/plugin";

type PluginEventDispatch = (detail: DesktopPetEventRecord) => Promise<unknown>;

const DISPATCH_INTERVAL_MS: Record<DesktopPetEventName, number> = {
	onPetClicked: 180,
	onPetDragged: 600,
	onPetIdle: 5000,
	onEmotionChanged: 700,
	onSpeechStart: 0,
	onSpeechEnd: 0,
	onToolStart: 0,
	onToolEnd: 0,
	requestPetAction: 0,
};

export class PetPluginEventDispatcher {
	private readonly dispatchedAt = new Map<DesktopPetEventName, number>();

	constructor(
		private readonly getDispatch: () => PluginEventDispatch | undefined,
		private readonly onError: (error: unknown) => void,
	) {}

	dispatch(detail: DesktopPetEventRecord): void {
		const dispatch = this.getDispatch();
		if (!dispatch) {
			return;
		}
		const now = Date.now();
		const intervalMs = DISPATCH_INTERVAL_MS[detail.event] ?? 0;
		const lastDispatchedAt = this.dispatchedAt.get(detail.event) ?? 0;
		if (now - lastDispatchedAt < intervalMs) {
			return;
		}
		this.dispatchedAt.set(detail.event, now);
		void dispatch(detail).catch(this.onError);
	}
}
