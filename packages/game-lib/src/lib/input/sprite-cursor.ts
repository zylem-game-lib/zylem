import { isEditorInteractionActive } from '../debug/debug-state';
import type { CursorSprite, SpriteCursorConfig } from '../game/game-interfaces';

/** One screen-space cursor for the game's renderer, independent of its cameras and players. */
export class SpriteCursor {
	private readonly listeners = new AbortController();
	private images = new Map<string, HTMLImageElement>();
	private sprites: SpriteCursorConfig = {};
	private visible: HTMLImageElement | null = null;
	private previousCursor = '';
	private previousPriority = '';
	private pressed = false;
	private hovered = false;
	private state: string | null = null;
	private editing = false;
	position: { clientX: number; clientY: number } | null = null;

	constructor(readonly canvas: HTMLCanvasElement, private overlay: HTMLElement) {
		const options = { capture: true, signal: this.listeners.signal };
		// Placement and HUD targets can consume a press at the canvas in the capture phase.
		const host = canvas.parentElement ?? canvas;
		for (const event of ['pointerover', 'pointermove', 'pointerdown', 'pointerup'] as const) {
			host.addEventListener(event, this.onPointer, options);
		}
		canvas.addEventListener('pointerleave', this.clearPointer, options);
		canvas.addEventListener('pointercancel', this.clearPointer, options);
		document.addEventListener('pointerlockchange', this.clearPointer, options);
		window.addEventListener('blur', this.clearPointer, options);
		window.addEventListener('scroll', this.onLayout, options);
		window.addEventListener('resize', this.onLayout, options);
	}

	configure(config: SpriteCursorConfig | false): void {
		this.sprites = config || {};
		const next = new Map<string, HTMLImageElement>();
		for (const sprite of Object.values(this.sprites)) {
			const file = typeof sprite === 'string' ? sprite : sprite?.file;
			if (file && !next.has(file)) next.set(file, this.images.get(file) ?? this.load(file));
		}
		for (const [file, image] of this.images) {
			if (!next.has(file)) image.onload = image.onerror = null;
		}
		this.images = next;
		this.render();
	}

	setState(state: string | null, hovered: boolean): void {
		const editing = isEditorInteractionActive();
		if (state === this.state && hovered === this.hovered && editing === this.editing) return;
		this.state = state;
		this.hovered = hovered;
		this.editing = editing;
		this.render();
	}

	dispose(): void {
		this.listeners.abort();
		this.clearPointer();
		this.configure(false);
	}

	private load(file: string): HTMLImageElement {
		const image = document.createElement('img');
		image.dataset.zylemCursor = '';
		image.alt = '';
		image.setAttribute('aria-hidden', 'true');
		image.draggable = false;
		Object.assign(image.style, {
			position: 'absolute', left: '0', top: '0', width: 'auto', height: 'auto',
			maxWidth: 'none', maxHeight: 'none', pointerEvents: 'none', userSelect: 'none',
			imageRendering: 'pixelated', zIndex: '2147483647',
		});
		image.onload = image.onerror = this.render;
		image.src = file;
		return image;
	}

	private clearPointer = (): void => {
		this.position = null;
		this.pressed = false;
		this.hide();
	};

	private onPointer = (event: PointerEvent): void => {
		if (!event.composedPath().includes(this.canvas)) return;
		if (event.pointerType !== 'mouse' || document.pointerLockElement) {
			this.clearPointer();
			return;
		}
		this.position = { clientX: event.clientX, clientY: event.clientY };
		this.pressed = (event.buttons & 1) !== 0;
		if (this.canvas.hasPointerCapture?.(event.pointerId)) this.onLayout();
		else this.render();
	};

	private onLayout = (): void => {
		if (!this.position) return;
		const { clientX, clientY } = this.position;
		const rect = this.canvas.getBoundingClientRect();
		if (clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) {
			this.clearPointer();
		} else {
			this.render();
		}
	};

	private ready(state: string | null): CursorSprite | undefined {
		if (state === null || !Object.hasOwn(this.sprites, state)) return;
		const sprite = this.sprites[state];
		const file = typeof sprite === 'string' ? sprite : sprite?.file;
		const image = file && this.images.get(file);
		if (image && image.complete && image.naturalWidth > 0) return sprite;
	}

	private render = (): void => {
		if (!this.position || document.pointerLockElement || isEditorInteractionActive()) return this.hide();
		const sprite = this.ready(this.state)
			?? (this.pressed ? this.ready('pressed') : undefined)
			?? (this.hovered ? this.ready('hover') : undefined)
			?? this.ready('default');
		if (!sprite) return this.hide();
		const image = this.images.get(typeof sprite === 'string' ? sprite : sprite.file)!;
		if (image !== this.visible) {
			if (this.visible) this.visible.remove();
			else {
				this.previousCursor = this.canvas.style.getPropertyValue('cursor');
				this.previousPriority = this.canvas.style.getPropertyPriority('cursor');
				this.canvas.style.setProperty('cursor', 'none', 'important');
			}
			this.overlay.appendChild(image);
			this.visible = image;
		}
		const rect = this.overlay.getBoundingClientRect();
		const hotspot = typeof sprite === 'string' ? undefined : sprite.hotspot;
		const x = (this.position.clientX - rect.left) * (rect.width ? this.overlay.offsetWidth / rect.width : 1);
		const y = (this.position.clientY - rect.top) * (rect.height ? this.overlay.offsetHeight / rect.height : 1);
		image.style.transform = `translate(${x - (hotspot?.[0] ?? 0)}px, ${y - (hotspot?.[1] ?? 0)}px)`;
	};

	private hide(): void {
		if (!this.visible) return;
		this.visible.remove();
		this.visible = null;
		if (this.canvas.style.cursor === 'none') {
			this.canvas.style.setProperty('cursor', this.previousCursor, this.previousPriority);
		}
	}
}
