import { CanvasTexture, Group, LinearFilter, NearestFilter, Sprite, SpriteMaterial, SRGBColorSpace } from 'three';
import type { OrthographicCamera, PerspectiveCamera } from 'three';
import { normalizeVec3 } from '../core/vector';
import { checkDimensions, createGraphicsSurface, drawGraphicsItems, type GraphicsItem, type GraphicsSurfaceOptions } from '../graphics/graphics-items';
import type { ZylemCamera } from '../camera/zylem-camera';
import { finalizeEntityCloneSupport, GameEntity, type GameEntityOptions } from './entity';
import { viewPlaneHalfExtents } from './screen-anchor';

/** A layer's raster dimensions in pixels are independent of its world position and size. @public */
export interface CanvasLayerOptions extends GraphicsSurfaceOptions, Pick<GameEntityOptions, 'name' | 'position' | 'size' | 'visible'> {
	/** Fill the viewport instead of placing the image in world space. */
	stickToViewport?: boolean;
	renderOrder?: number;
	depthTest?: boolean;
	depthWrite?: boolean;
}

/** Allocate one surface per spawn. Its texture can be reused across every redraw. */
export function createLayerSurface(options: CanvasLayerOptions) {
	const { pixelArt, stickToViewport } = options;
	const { canvas, ctx } = createGraphicsSurface(options);
	const texture = new CanvasTexture(canvas);
	texture.colorSpace = SRGBColorSpace;
	texture.minFilter = texture.magFilter = pixelArt ? NearestFilter : LinearFilter;
	texture.generateMipmaps = false;
	const sprite = new Sprite(new SpriteMaterial({
		map: texture,
		transparent: true,
		depthTest: options.depthTest ?? !stickToViewport,
		depthWrite: options.depthWrite ?? false,
	}));
	sprite.renderOrder = options.renderOrder ?? 0;
	return {
		ctx, texture, sprite,
		dispose() {
			sprite.removeFromParent();
			sprite.material.dispose();
			texture.dispose();
		},
	};
}

export const CANVAS_LAYER_TYPE = Symbol('CanvasLayer');

/** A stage-owned, collider-free 2D drawing surface. @public */
export class ZylemCanvasLayer extends GameEntity<CanvasLayerOptions> {
	static type = CANVAS_LAYER_TYPE;
	override group = new Group();
	private surface?: ReturnType<typeof createLayerSurface>;

	constructor(options: CanvasLayerOptions) {
		super();
		const { width, height, stickToViewport } = options;
		checkDimensions(width, height);
		const position = normalizeVec3(stickToViewport ? undefined : options.position);
		const size = normalizeVec3(options.size, { x: width, y: height, z: 1 });
		this.options = { ...options, position, size };
		this.group.position.copy(position);
		this.group.visible = options.visible ?? true;
		this.onSetup(({ camera }) => {
			if (this.options.stickToViewport) (camera as ZylemCamera | undefined)?.camera.add(this.group);
		});
		this.onUnload(() => {
			this.surface?.dispose();
			this.surface = undefined;
		});
	}

	override create(): this {
		this.ensureSurface();
		return super.create();
	}

	// Drawing before stage.add() prepares the first frame. Do not erase it on spawn.
	private ensureSurface() {
		if (this.surface) return this.surface;
		const surface = createLayerSurface(this.options);
		const { sprite } = surface;
		if (this.options.stickToViewport) {
			// Read the projection after this frame's camera movement and zoom.
			sprite.frustumCulled = false;
			sprite.position.z = -1;
			sprite.onBeforeRender = (_renderer, _scene, camera) => {
				const { halfWidth, halfHeight } = viewPlaneHalfExtents(camera as OrthographicCamera | PerspectiveCamera, 1);
				sprite.scale.set(2 * halfWidth, 2 * halfHeight, 1);
				sprite.updateMatrixWorld();
			};
		} else {
			const { x, y } = normalizeVec3(this.options.size);
			sprite.scale.set(x, y, 1);
		}
		this.group.add(sprite);
		this.surface = surface;
		return surface;
	}

	/** Draw in canvas pixels. Each call preserves existing pixels and restores the context state. */
	draw(paint: (ctx: CanvasRenderingContext2D) => void): this {
		if (this.markedForRemoval) return this;
		const { ctx, texture } = this.ensureSurface();
		ctx.save();
		try {
			paint(ctx);
			texture.needsUpdate = true;
		} finally {
			ctx.restore();
		}
		return this;
	}

	/** Replace all pixels with the listed items. The optional origin offsets their coordinates in pixels. */
	setContent(items: readonly GraphicsItem[], { originX = 0, originY = 0 }: { originX?: number; originY?: number } = {}): this {
		return this.draw(ctx => {
			ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
			if (originX || originY) ctx.translate(originX, originY);
			drawGraphicsItems(ctx, items);
		});
	}

	/** Measure the unscaled width of a label in pixels using a CSS font shorthand. */
	measureText(text: string, font: string): number {
		if (this.markedForRemoval) return 0;
		const { ctx } = this.ensureSurface();
		ctx.save();
		try {
			ctx.font = font;
			return ctx.measureText(text).width;
		} finally {
			ctx.restore();
		}
	}

	/** A changed raster size clears the canvas, retaining its world bounds. */
	resize(width: number, height: number): this {
		if (width === this.options.width && height === this.options.height) return this;
		checkDimensions(width, height);
		this.options.width = width;
		this.options.height = height;
		if (this.surface) {
			this.surface.dispose();
			this.surface = undefined;
			this.ensureSurface();
		}
		return this;
	}

	/** Set the world-space center and displayed size without reallocating the raster. */
	setBounds(x: number, y: number, width: number, height: number, z = this.group.position.z): this {
		if (this.options.stickToViewport) return this;
		this.options.position = { x, y, z };
		this.options.size = { x: width, y: height, z: 1 };
		this.group.position.set(x, y, z);
		this.surface?.sprite.scale.set(width, height, 1);
		return this;
	}

	setVisible(visible: boolean): this {
		this.group.visible = this.options.visible = visible;
		return this;
	}
}

/** Create a drawable world or full-viewport layer. Add it with stage.add(). @public */
export function createCanvasLayer(options: CanvasLayerOptions): ZylemCanvasLayer {
	return finalizeEntityCloneSupport(new ZylemCanvasLayer(options), overrides => createCanvasLayer({ ...options, ...overrides }));
}
