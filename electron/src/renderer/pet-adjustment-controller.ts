import { t } from "@/i18n";
import { logger } from "./logger";

interface PetAdjustmentControllerOptions {
	getInteractMode: () => boolean;
	getEmbeddedActive: () => boolean;
	completeAdjustment: () => Promise<unknown> | undefined;
	cancelAdjustment: () => Promise<unknown> | undefined;
	showNotice: (message: string) => void;
}

export class PetAdjustmentController {
	private readonly saveButton = document.getElementById("pet-adjustment-save") as HTMLButtonElement | null;
	private readonly cancelButton = document.getElementById("pet-adjustment-cancel") as HTMLButtonElement | null;
	private actionPending = false;
	private keyboardActive = false;

	constructor(private readonly options: PetAdjustmentControllerOptions) {
		this.saveButton?.addEventListener("click", this.handleSave);
		this.cancelButton?.addEventListener("click", this.handleCancel);
		this.sync();
	}

	setKeyboardActive(active: boolean): void {
		if (this.keyboardActive === active) return;
		this.keyboardActive = active;
		if (active) window.addEventListener("keydown", this.handleKeyDown);
		else window.removeEventListener("keydown", this.handleKeyDown);
	}

	sync(): void {
		const disabled = !this.options.getInteractMode() || this.actionPending;
		if (this.saveButton) this.saveButton.disabled = disabled;
		if (this.cancelButton) this.cancelButton.disabled = disabled;
	}

	destroy(): void {
		this.setKeyboardActive(false);
		this.saveButton?.removeEventListener("click", this.handleSave);
		this.cancelButton?.removeEventListener("click", this.handleCancel);
	}

	private runAction(action: "save" | "cancel"): void {
		if (!this.options.getInteractMode() || this.actionPending) return;
		const task = action === "save"
			? this.options.completeAdjustment()
			: this.options.cancelAdjustment();
		if (!task) return;

		this.actionPending = true;
		this.sync();
		void task.catch((error: unknown) => {
			logger.error(`[PetRenderer] failed to ${action} adjustment:`, error);
			this.options.showNotice(action === "save" ? t("petRenderer.savePositionFailed") : t("petRenderer.cancelAdjustFailed"));
		}).finally(() => {
			this.actionPending = false;
			this.sync();
		});
	}

	private readonly handleSave = (event: MouseEvent): void => {
		event.stopPropagation();
		this.runAction("save");
	};

	private readonly handleCancel = (event: MouseEvent): void => {
		event.stopPropagation();
		this.runAction("cancel");
	};

	private readonly handleKeyDown = (event: KeyboardEvent): void => {
		if (!this.options.getEmbeddedActive() || !this.options.getInteractMode() || this.actionPending) return;
		if (event.key === "Escape") {
			event.preventDefault();
			this.runAction("cancel");
		}
	};
}
