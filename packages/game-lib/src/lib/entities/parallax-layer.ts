import { Group } from 'three';
import type { OrthographicCamera } from 'three';
import { normalizeVec2, VEC2_ONE, type Vec2Input } from '../core/vector';
import type { ImageRegion, ImageRepeat } from '../graphics/canvas-images';
import { parallaxWrapping, projectParallax } from '../graphics/parallax';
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
		texture.wrapS = parallaxWrapping(repeatX);
		texture.wrapT = parallaxWrapping(repeatY);
		sprite.position.z = z;
		sprite.frustumCulled = false;
		const motion = { x, y, tileWidth, tileHeight, repeatX, repeatY, pixelSnap, factorX: scroll.x, factorY: scroll.y };
		sprite.onBeforeRender = (_renderer, _scene, current) => {
			const camera = current as OrthographicCamera;
			if (camera.isOrthographicCamera) projectParallax(sprite, texture, camera, motion, z);
		};
		group.add(sprite);
	});
	entity.onUnload(() => {
		surface?.dispose();
		surface = undefined;
	});
	return entity.finalizeCloneSupport(overrides => createParallaxLayer({ ...options, ...overrides }));
}
