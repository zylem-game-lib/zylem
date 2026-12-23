import { AspectRatioDelegate, AspectRatioValue } from '../device/aspect-ratio';
import { disableBrowserHighlights } from '../input/browser-highlights';

export interface GameCanvasOptions {
	id: string;
	container?: HTMLElement;
	containerId?: string;
	canvas?: HTMLCanvasElement;
	bodyBackground?: string;
	fullscreen?: boolean;
	aspectRatio: AspectRatioValue | number;
}

/**
 * GameCanvas is a DOM delegate that owns:
 * - container lookup/creation and styling (including fullscreen centering)
 * - body background application
 * - canvas mounting into container
 * - aspect ratio sizing via AspectRatioDelegate
 */
export class GameCanvas {
	id: string;
	container!: HTMLElement;
	canvas!: HTMLCanvasElement;
	bodyBackground?: string;
	fullscreen: boolean;
	aspectRatio: number;
	private ratioDelegate: AspectRatioDelegate | null = null;
	private overlayContainer: HTMLDivElement | null = null;

	constructor(options: GameCanvasOptions) {
		this.id = options.id;
		this.container = this.ensureContainer(options.containerId ?? options.id, options.container);
		this.canvas = options.canvas ?? document.createElement('canvas');
		this.bodyBackground = options.bodyBackground;
		this.fullscreen = Boolean(options.fullscreen);
		this.aspectRatio = typeof options.aspectRatio === 'number' ? options.aspectRatio : options.aspectRatio;
	}

	applyBodyBackground() {
		if (this.bodyBackground) {
			document.body.style.background = this.bodyBackground;
		}
	}

	mountCanvas() {
		this.mountChildren(this.canvas);
	}

	mountRenderer(rendererDom: HTMLCanvasElement, onResize: (width: number, height: number) => void) {
		this.mountChildren(rendererDom);
		this.canvas = rendererDom;
		this.attachAspectRatio(onResize);
	}

	getOverlayContainer(): HTMLElement {
		return this.ensureOverlayContainer();
	}

	centerIfFullscreen() {
		if (!this.fullscreen) return;
		const style = this.container.style;
		style.display = 'flex';
		style.alignItems = 'center';
		style.justifyContent = 'center';
		style.position = 'relative';
		style.inset = '0';
	}

	attachAspectRatio(onResize: (width: number, height: number) => void) {
		if (!this.ratioDelegate) {
			this.ratioDelegate = new AspectRatioDelegate({
				container: this.container,
				canvas: this.canvas,
				aspectRatio: this.aspectRatio,
				onResize
			});
			this.ratioDelegate.attach();
		} else {
			this.ratioDelegate.canvas = this.canvas;
			this.ratioDelegate.onResize = onResize;
			this.ratioDelegate.aspectRatio = this.aspectRatio;
			this.ratioDelegate.apply();
		}
	}

	setAspectRatio(aspectRatio: number): void {
		this.aspectRatio = aspectRatio;
		if (this.ratioDelegate) {
			this.ratioDelegate.aspectRatio = aspectRatio;
			this.ratioDelegate.apply();
		}
	}

	reapplyLayout(): void {
		this.ratioDelegate?.apply();
	}

	destroy() {
		this.ratioDelegate?.detach();
		this.ratioDelegate = null;
	}

	private mountChildren(canvasElement: HTMLCanvasElement): void {
		disableBrowserHighlights(canvasElement);
		while (this.container.firstChild) {
			this.container.removeChild(this.container.firstChild);
		}
		this.container.appendChild(canvasElement);
		this.container.appendChild(this.ensureOverlayContainer());
	}

	private ensureOverlayContainer(): HTMLDivElement {
		if (this.overlayContainer) return this.overlayContainer;

		const overlay = document.createElement('div');
		overlay.dataset.zylemOverlayRoot = 'true';
		overlay.style.position = 'absolute';
		overlay.style.inset = '0';
		overlay.style.pointerEvents = 'none';
		overlay.style.touchAction = 'none';
		overlay.style.zIndex = '10';
		this.overlayContainer = overlay;
		return overlay;
	}

	private ensureContainer(containerId?: string, existing?: HTMLElement | null): HTMLElement {
		if (existing) return existing;
		if (containerId) {
			const found = document.getElementById(containerId);
			if (found) return found;
		}
		const id = containerId || this.id || 'zylem-root';
		const el = document.createElement('main');
		el.setAttribute('id', id);
		el.style.position = 'relative';
		el.style.width = '100%';
		el.style.height = '100%';
		document.body.appendChild(el);
		return el;
	}
}
