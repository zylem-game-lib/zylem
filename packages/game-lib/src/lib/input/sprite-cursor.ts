import { isEditorInteractionActive } from '../debug/debug-state';
import type { CursorSprite, SpriteCursorConfig } from '../game/game-interfaces';

function source(sprite: CursorSprite): string {
	return typeof sprite === 'string' ? sprite : 'sheet' in sprite ? sprite.sheet : sprite.file;
}

/** One screen-space cursor for the game's renderer, independent of its cameras and players. */
export class SpriteCursor {
	private readonly listeners = new AbortController();
	private images = new Map<string, HTMLImageElement>();
	private sprites: SpriteCursorConfig = {};
	private visible: HTMLImageElement | null = null;
	private active?: CursorSprite;
	private frame = 0;
	private timer?: number;
	private previousCursor = '';
	private previousPriority = '';
	private pressed = false;
	private hovered = false;
	private state: string | null = null;
	private editing = false;
	position: { clientX: number; clientY: number } | null = null;

	constructor(private target: HTMLElement, private overlay: HTMLElement) {
		const options = { capture: true, signal: this.listeners.signal };
		// The host survives renderer swaps. Listen before HUD and placement targets consume a press.
		const host = target.parentElement ?? target;
		for (const event of ['pointerover', 'pointermove', 'pointerdown', 'pointerup'] as const) {
			host.addEventListener(event, this.onPointer, options);
		}
		host.addEventListener('pointerleave', event => {
			if (event.target === this.target) this.clearPointer();
		}, options);
		host.addEventListener('pointercancel', this.clearPointer, options);
		document.addEventListener('pointerlockchange', this.clearPointer, options);
		window.addEventListener('blur', this.clearPointer, options);
		window.addEventListener('scroll', this.onLayout, options);
		window.addEventListener('resize', this.onLayout, options);
	}

	configure(config: SpriteCursorConfig | false, target = this.target): void {
		if (target !== this.target) {
			this.hide();
			this.target = target;
			if (this.position && !this.containsPointer()) this.clearPointer();
		}
		this.sprites = config || {};
		const next = new Map<string, HTMLImageElement>();
		for (const sprite of Object.values(this.sprites)) {
			const file = sprite && source(sprite);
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
			imageRendering: 'pixelated', zIndex: '2147483647', transformOrigin: 'top left',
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
		if (!event.composedPath().includes(this.target)) return;
		if (event.pointerType !== 'mouse' || document.pointerLockElement) {
			this.clearPointer();
			return;
		}
		this.position = { clientX: event.clientX, clientY: event.clientY };
		this.pressed = (event.buttons & 1) !== 0;
		if (this.target.hasPointerCapture?.(event.pointerId)) this.onLayout();
		else this.render();
	};

	private containsPointer(): boolean {
		if (!this.position) return false;
		const { clientX, clientY } = this.position;
		const rect = this.target.getBoundingClientRect();
		return clientX >= rect.left && clientX < rect.right && clientY >= rect.top && clientY < rect.bottom;
	}

	private onLayout = (): void => {
		if (!this.position) return;
		if (this.containsPointer()) this.render();
		else this.clearPointer();
	};

	private ready(state: string | null): CursorSprite | undefined {
		if (state === null || !Object.hasOwn(this.sprites, state)) return;
		const sprite = this.sprites[state];
		if (!sprite) return;
		const image = this.images.get(source(sprite));
		if (!image?.complete || !image.naturalWidth) return;
		if (sprite !== this.active && typeof sprite === 'object' && 'sheet' in sprite) {
			if (!sprite.frames.length || sprite.frames.some(([x, y, w, h]) =>
				x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > image.naturalWidth || y + h > image.naturalHeight,
			)) return;
		}
		return sprite;
	}

	private select(sprite?: CursorSprite): void {
		if (this.active === sprite) return;
		if (this.timer !== undefined) window.clearInterval(this.timer);
		this.timer = undefined;
		this.active = sprite;
		this.frame = 0;
		if (typeof sprite === 'object' && 'sheet' in sprite && sprite.frames.length > 1) {
			// The simulation may be paused or between stages during loading.
			this.timer = window.setInterval(() => {
				this.frame = (this.frame + 1) % sprite.frames.length;
				this.render();
			}, sprite.frameMs ?? 100);
		}
	}

	private render = (): void => {
		if (!this.position || document.pointerLockElement || isEditorInteractionActive()) return this.hide();
		const sprite = this.ready(this.state)
			?? (this.pressed ? this.ready('pressed') : undefined)
			?? (this.hovered ? this.ready('hover') : undefined)
			?? this.ready('default');
		if (!sprite) return this.hide();
		const image = this.images.get(source(sprite))!;
		this.select(sprite);
		if (image !== this.visible) {
			if (this.visible) this.visible.remove();
			else {
				this.previousCursor = this.target.style.getPropertyValue('cursor');
				this.previousPriority = this.target.style.getPropertyPriority('cursor');
				this.target.style.setProperty('cursor', 'none', 'important');
			}
			this.overlay.appendChild(image);
			this.visible = image;
		}
		const rect = this.overlay.getBoundingClientRect();
		const hotspot = typeof sprite === 'string' ? undefined : sprite.hotspot;
		const x = (this.position.clientX - rect.left) * (rect.width ? this.overlay.offsetWidth / rect.width : 1);
		const y = (this.position.clientY - rect.top) * (rect.height ? this.overlay.offsetHeight / rect.height : 1);
		const translate = `translate(${x - (hotspot?.[0] ?? 0)}px, ${y - (hotspot?.[1] ?? 0)}px)`;
		if (typeof sprite === 'object' && 'sheet' in sprite) {
			const [left, top, width, height] = sprite.frames[this.frame];
			const [w, h] = sprite.size ?? [width, height];
			image.style.width = `${width}px`;
			image.style.height = `${height}px`;
			image.style.objectFit = 'none';
			image.style.objectPosition = `${-left}px ${-top}px`;
			image.style.imageRendering = w < width || h < height ? 'auto' : 'pixelated';
			image.style.transform = `${translate} scale(${w / width}, ${h / height})`;
		} else {
			image.style.width = image.style.height = 'auto';
			image.style.objectFit = image.style.objectPosition = '';
			image.style.imageRendering = 'pixelated';
			image.style.transform = translate;
		}
	};

	private hide(): void {
		this.select();
		if (!this.visible) return;
		this.visible.remove();
		this.visible = null;
		if (this.target.style.cursor === 'none') {
			this.target.style.setProperty('cursor', this.previousCursor, this.previousPriority);
		}
	}
}
