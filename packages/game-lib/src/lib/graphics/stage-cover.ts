import { Vector3 } from 'three';
import { GameEntity } from '../entities/entity';
import { ZylemSprite } from '../entities/sprite';
import type { GameCanvas } from '../game/game-canvas';
import type { Stage } from '../stage/stage';
import type { ResolvedStageTransition, StageTransitionCover } from './stage-transition';

/**
 * A display-owned mask can remain opaque while the stage renderer is stopped,
 * resized or compiling its first frame. The mask uses one small pixel buffer.
 */
export class StageCover {
	private readonly controller = new AbortController();
	readonly signal = this.controller.signal;
	private readonly mask = document.createElement('canvas');
	private readonly context: CanvasRenderingContext2D;
	private readonly point = new Vector3();

	constructor(private display: GameCanvas, private options: StageTransitionCover,
		private timing: ResolvedStageTransition) {
		this.mask.setAttribute('aria-hidden', 'true');
		Object.assign(this.mask.style, {
			position: 'absolute', inset: '0', width: '100%', height: '100%',
			zIndex: '100', imageRendering: 'pixelated', pointerEvents: 'auto', touchAction: 'none',
		});
		for (const event of ['pointerdown', 'pointerup', 'click']) {
			this.mask.addEventListener(event, e => e.stopPropagation());
		}
		this.context = this.mask.getContext('2d', { willReadFrequently: true })!;
		display.getOverlayContainer().appendChild(this.mask);
	}

	dispose() {
		this.controller.abort();
		this.mask.remove();
	}

	/** Await a real presentation frame even when gameplay or the renderer is paused. */
	private frame(): Promise<number> {
		return new Promise((resolve, reject) => {
			this.signal.throwIfAborted();
			const id = requestAnimationFrame(time => {
				this.signal.removeEventListener('abort', cancel);
				resolve(time);
			});
			const cancel = () => {
				cancelAnimationFrame(id);
				reject(this.signal.reason);
			};
			this.signal.addEventListener('abort', cancel, { once: true });
		});
	}

	async prepare() {
		this.signal.throwIfAborted();
		if (!this.options.prepare) return;
		const cancelled = new Promise<void>(resolve =>
			this.signal.addEventListener('abort', () => resolve(), { once: true }));
		await Promise.race([this.options.prepare(this.signal), cancelled]);
		this.signal.throwIfAborted();
	}

	private makeMask(stage: Stage, focus: GameEntity<any> | undefined, effect: 'iris' | 'dissolve') {
		const bounds = this.mask.getBoundingClientRect();
		const scale = 256 / Math.max(1, bounds.width, bounds.height);
		const w = this.mask.width = Math.max(1, Math.round(bounds.width * scale));
		const h = this.mask.height = Math.max(1, Math.round(bounds.height * scale));
		let x = w / 2, y = h / 2;
		const camera = stage.wrappedStage?.cameraManagerRef?.primaryCamera ?? stage.wrappedStage?.cameraRef;
		if (camera && focus?.group) {
			camera.camera.updateMatrixWorld();
			focus.group.getWorldPosition(this.point).project(camera.camera);
			const rect = this.display.canvas.getBoundingClientRect();
			const vp = camera.viewport;
			const u = vp.x + (1 + this.point.x) / 2 * vp.width;
			const v = 1 - vp.y - (1 + this.point.y) / 2 * vp.height;
			x = Math.max(0, Math.min(w, (rect.left - bounds.left + u * rect.width) * scale));
			y = Math.max(0, Math.min(h, (rect.top - bounds.top + v * rect.height) * scale));
		}
		const far = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));
		const edge = Math.max(2, h * 0.045);
		const order = new Uint8Array(w * h);
		let seed = 12345;
		for (let i = 0; i < order.length; i++) {
			seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
			const noise = seed / 4294967296;
			let threshold = noise;
			if (effect === 'iris') {
				const dx = i % w + 0.5 - x;
				const dy = Math.floor(i / w) + 0.5 - y;
				threshold = (far - Math.sqrt(dx * dx + dy * dy) + edge * noise) / (far + edge);
			}
			order[i] = Math.round(1 + Math.max(0, Math.min(1, threshold)) * 253);
		}
		this.context.fillStyle = this.options.color ?? '#000';
		this.context.fillRect(0, 0, w, h);
		return { pixels: this.context.getImageData(0, 0, w, h), order };
	}

	async animate(stage: Stage, leg: 'close' | 'open') {
		this.signal.throwIfAborted();
		// Give the mounted scene a render frame under the opaque cover before its first reveal.
		if (leg === 'open') await this.frame();
		const target = this.options.focus ? stage.wrappedStage?.entityDelegate.getEntityByName(this.options.focus, false) : undefined;
		const focus = target instanceof GameEntity ? target : undefined;
		const sprite = focus instanceof ZylemSprite ? focus : undefined;
		const effect = this.options[leg] ?? 'iris';
		let mask = this.makeMask(stage, focus, effect);
		let width = this.mask.clientWidth, height = this.mask.clientHeight;
		if (leg === 'close') this.context.clearRect(0, 0, mask.pixels.width, mask.pixels.height);
		const duration = this.timing.duration / 2;
		let elapsed = 0;
		const start = performance.now();
		let previous = start;
		do {
			const now = await this.frame();
			const delta = Math.max(0, Math.min((now - previous) / 1000, 0.05));
			previous = now;
			elapsed = Math.min(duration, Math.max(0, (now - start) / 1000));
			if (width !== this.mask.clientWidth || height !== this.mask.clientHeight) {
				width = this.mask.clientWidth;
				height = this.mask.clientHeight;
				mask = this.makeMask(stage, focus, effect);
			}
			const { pixels, order } = mask;
			const t = elapsed === duration ? 1 : this.timing.easing(elapsed / duration);
			const cutoff = 255 * (leg === 'close' ? t : 1 - t);
			if (sprite && this.options.animation) sprite.setAnimation(this.options.animation, delta);
			for (let i = 0; i < order.length; i++) pixels.data[i * 4 + 3] = order[i]! <= cutoff ? 255 : 0;
			this.context.putImageData(pixels, 0, 0);
		} while (elapsed < duration);
		// Present the last frame before expensive setup or removing the mask.
		await this.frame();
	}
}
