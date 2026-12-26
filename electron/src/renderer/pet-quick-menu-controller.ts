import { t } from "@/i18n";
import { logger } from "./logger";

interface PetQuickMenuControllerOptions {
	isLocked: () => boolean;
	isClickThrough: () => boolean;
	requestMousePassthrough: (enabled: boolean, reason: string, immediate?: boolean) => void;
	syncMouseCaptureFromLastPoint: (reason: string, immediate?: boolean) => void;
}

export class PetQuickMenuController {
	private menu: HTMLDivElement | null = null;
	private restoreClickThrough: boolean | null = null;

	constructor(private readonly options: PetQuickMenuControllerOptions) {}

	get isOpen(): boolean {
		return this.menu?.style.display === "block";
	}

	contains(target: EventTarget | null): boolean {
		return target instanceof Node && Boolean(this.menu?.contains(target));
	}

	show(clientX: number, clientY: number): void {
		const menu = this.ensureMenu();
		if (this.restoreClickThrough === null) {
			this.restoreClickThrough = this.options.isClickThrough();
		}
		menu.style.left = `${Math.min(Math.max(8, clientX), Math.max(8, window.innerWidth - 156))}px`;
		menu.style.top = `${Math.min(Math.max(8, clientY), Math.max(8, window.innerHeight - 170))}px`;
		menu.style.display = "block";
		menu.focus({ preventScroll: true });
		// A click-through BrowserWindow cannot receive menu button clicks. Keep the
		// window interactive until the menu closes, then restore the saved setting.
		if (this.options.isClickThrough()) {
			void window.live2dApi?.pet.setClickThrough?.(false);
		}
		this.options.requestMousePassthrough(false, "quick-menu", true);
	}

	hide(): void {
		const restoreClickThrough = this.restoreClickThrough;
		this.restoreClickThrough = null;
		if (this.menu) this.menu.style.display = "none";
		if (restoreClickThrough === true) {
			void window.live2dApi?.pet.setClickThrough?.(true);
		} else if (this.options.isClickThrough()) {
			this.options.requestMousePassthrough(true, "quick-menu-close", true);
		} else {
			this.options.syncMouseCaptureFromLastPoint("quick-menu-close", true);
		}
	}

	destroy(): void {
		this.menu?.remove();
		this.menu = null;
		this.restoreClickThrough = null;
	}

	private ensureMenu(): HTMLDivElement {
		if (this.menu) return this.menu;
		const menu = document.createElement("div");
		menu.className = "pet-quick-menu";
		menu.tabIndex = -1;
		menu.setAttribute("role", "menu");
		menu.addEventListener("pointerdown", (event) => event.stopPropagation());
		menu.addEventListener("mousedown", (event) => event.stopPropagation());
		menu.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			event.stopPropagation();
		});
		menu.addEventListener("keydown", (event) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			this.hide();
		});

		const addButton = (label: string, action: () => void | Promise<unknown>) => {
			const button = document.createElement("button");
			button.type = "button";
			button.setAttribute("role", "menuitem");
			button.textContent = label;
			button.addEventListener("click", (event) => {
				event.stopPropagation();
				button.disabled = true;
				try {
					Promise.resolve(action()).catch((error: unknown) => {
						logger.warn("[PetRenderer] quick menu action failed:", error);
					}).finally(() => {
						button.disabled = false;
						this.hide();
					});
				} catch (error) {
					logger.warn("[PetRenderer] quick menu action failed:", error);
					button.disabled = false;
					this.hide();
				}
			});
			menu.appendChild(button);
		};

		addButton(t("petRenderer.menu.openChat"), () => window.live2dApi?.pet.openChatCenter?.());
		addButton(t("petRenderer.menu.lockToggle"), () => window.live2dApi?.pet.setLocked?.(!this.options.isLocked()));
		addButton(t("petRenderer.menu.snapBottomRight"), () => window.live2dApi?.pet.snapBottomRight?.());
		addButton(t("petRenderer.menu.clickThrough"), () => window.live2dApi?.pet.setClickThrough?.(true));
		addButton(t("petRenderer.menu.reloadModel"), () => window.live2dApi?.pet.reloadRenderer?.());
		addButton(t("petRenderer.menu.close"), () => undefined);

		document.body.appendChild(menu);
		this.menu = menu;
		return menu;
	}
}
