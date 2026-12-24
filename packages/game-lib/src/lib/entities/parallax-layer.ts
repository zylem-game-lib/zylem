import { ClampToEdgeWrapping, Group, MirroredRepeatWrapping, RepeatWrapping } from 'three';
import type { OrthographicCamera } from 'three';
import { normalizeVec2, VEC2_ONE, type Vec2Input } from '../core/vector';
import type { ImageRegion, ImageRepeat } from '../graphics/canvas-images';
import { createLayerSurface, type CanvasLayerOptions } from './canvas-layer';
import { GameEntity } from './entity';

/** An image strip or tiled plane following a 2D orthographic camera. @public */
export interface ParallaxLayerOptions extends Pick<CanvasLayerOptions,
	'name' | 'visible' | 'renderOrder' | 'depthTest' | 'depthWrite' | 'pixelArt'> {
	/** Supply a decoded image (see loadImage) or a canvas. The layer copies it on spawn. */
	image: HTMLImageElement | HTMLCanvasElement | ImageBitmap;
	/** Crop in source pixels. Defaults to the entire image. */
	source?: ImageRegion;
	/** Top-left origin in world coordinates (+Y up). */
	x?: number;
	y?: number;
	z?: number;
	/** World dimensions of one tile, defaulting to the source dimensions. */
	tileWidth?: number;
	tileHeight?: number;
	/** Apparent scroll per axis, relative to the viewport's top left. 0 follows the screen, 1 stays in the world. */
	factor?: Vec2Input;
	/** Defaults to a horizontally repeated strip. */
	repeatX?: ImageRepeat;
	repeatY?: ImageRepeat;
	/** Snap the tile origin to whole world units for pixel-art scenes. */
	pixelSnap?: boolean;
}

function wrapping(mode: ImageRepeat) {
	return mode === 'none' ? ClampToEdgeWrapping : mode === 'mirror' ? MirroredRepeatWrapping : RepeatWrapping;
}

function fullImage(image: ParallaxLayerOptions['image']): ImageRegion {
	return 'naturalWidth' in image
		? [0, 0, image.naturalWidth, image.naturalHeight]
		: [0, 0, image.width, image.height];
}

/** Create a collider-free parallax layer for a Fixed2D camera. @public */
export function createParallaxLayer(options: ParallaxLayerOptions): GameEntity<ParallaxLayerOptions> {
	const entity = new GameEntity<ParallaxLayerOptions>();
	entity.options = { ...options };
	const group = entity.group = new Group();
	let surface: ReturnType<typeof createLayerSurface> | undefined;

	entity.onSetup(() => {
		const { image, source = fullImage(image), x = 0, y = 0, z = -1,
			tileWidth = source[2], tileHeight = source[3], repeatX = 'repeat', repeatY = 'none',
			factor, pixelSnap } = entity.options;
		if (!Number.isFinite(tileWidth) || tileWidth <= 0 || !Number.isFinite(tileHeight) || tileHeight <= 0) {
			throw new RangeError('Parallax tile dimensions must be finite and positive.');
		}
		const scroll = normalizeVec2(factor, VEC2_ONE);
		const [sx, sy, width, height] = source;
		// Crop once so texture wrapping cannot sample adjacent cells in the atlas.
		surface = createLayerSurface({ ...entity.options, width, height });
		const { ctx, sprite, texture } = surface;
		ctx.drawImage(image, sx, sy, width, height, 0, 0, width, height);
		texture.wrapS = wrapping(repeatX);
		texture.wrapT = wrapping(repeatY);
		sprite.position.z = z;
		sprite.frustumCulled = false;
		// Entity ticks precede the camera pipeline. Use the committed projection for
		// each render pass so both panning and zooming land on the current frame.
		sprite.onBeforeRender = (_renderer, _scene, current) => {
			const camera = current as OrthographicCamera;
			if (!camera.isOrthographicCamera) return;
			const cx = camera.position.x + (camera.left + camera.right) / 2;
			const cy = camera.position.y + (camera.top + camera.bottom) / 2;
			const w = (camera.right - camera.left) / camera.zoom;
			const h = (camera.top - camera.bottom) / camera.zoom;
			const left = cx - w / 2;
			const top = cy + h / 2;
			let originX = x + left * (1 - scroll.x);
			let originY = y + top * (1 - scroll.y);
			if (pixelSnap) {
				originX = Math.round(originX);
				originY = Math.round(originY);
			}
			const tileX = repeatX !== 'none';
			const tileY = repeatY !== 'none';
			sprite.position.set(tileX ? cx : originX + tileWidth / 2, tileY ? cy : originY - tileHeight / 2, z);
			sprite.scale.set(tileX ? w : tileWidth, tileY ? h : tileHeight, 1);
			texture.repeat.set(tileX ? w / tileWidth : 1, tileY ? h / tileHeight : 1);
			// UVs start at the bottom left. Two tiles preserve mirror parity.
			texture.offset.set(tileX ? ((left - originX) / tileWidth) % 2 : 0,
				tileY ? (1 + (top - h - originY) / tileHeight) % 2 : 0);
			sprite.updateMatrixWorld();
		};
		group.add(sprite);
	});
	entity.onUnload(() => {
		surface?.dispose();
		surface = undefined;
	});
	return entity.finalizeCloneSupport(overrides => createParallaxLayer({ ...options, ...overrides }));
}
