import { ImageLoader } from 'three';

/** A source crop in pixels from the top left of the image. @public */
export type ImageRegion = readonly [x: number, y: number, width: number, height: number];

/** Mirror alternates the orientation of consecutive tiles. @public */
export type ImageRepeat = 'none' | 'repeat' | 'mirror';

/** Load and decode artwork for use by canvas and parallax layers. @public */
export async function loadImage(url: string): Promise<HTMLImageElement> {
	const image = await new ImageLoader().loadAsync(url);
	await image.decode();
	return image;
}

/** A zero-based frame from a row-major sprite sheet, centered at (x, y). @public */
export interface SpriteFrameOptions {
	frame: number;
	columns: number;
	width: number;
	height: number;
	x: number;
	y: number;
	scale?: number;
	flipX?: boolean;
	/** Clockwise angle in radians before mirroring. */
	rotation?: number;
}

/** Draw a sprite frame and restore the caller's transform. @public */
export function drawSpriteFrame(ctx: CanvasRenderingContext2D, image: CanvasImageSource, options: SpriteFrameOptions): void {
	const { frame, columns, width, height, x, y, scale = 1, flipX, rotation } = options;
	ctx.save();
	try {
		ctx.translate(x, y);
		ctx.scale(flipX ? -scale : scale, scale);
		if (rotation) ctx.rotate(rotation);
		ctx.drawImage(image, frame % columns * width, Math.floor(frame / columns) * height, width, height,
			-width / 2, -height / 2, width, height);
	} finally {
		ctx.restore();
	}
}

/** Repeat a source region across a destination rectangle in canvas coordinates. @public */
export interface RepeatedImageOptions {
	source: ImageRegion;
	x: number;
	y: number;
	width: number;
	height: number;
	/** Destination tile dimensions default to the source dimensions. */
	tileWidth?: number;
	tileHeight?: number;
	/** Offsets from the destination's top left, positive right and down. */
	offsetX?: number;
	offsetY?: number;
	/** Defaults to repeat horizontally and draw a single row vertically. */
	repeatX?: ImageRepeat;
	repeatY?: ImageRepeat;
	pixelSnap?: boolean;
}

/** Cover a clipped rectangle with a tiled or alternating mirrored image. @public */
export function drawRepeatedImage(ctx: CanvasRenderingContext2D, image: CanvasImageSource, options: RepeatedImageOptions): void {
	const { source: [sx, sy, sw, sh], x, y, width, height, tileWidth = sw, tileHeight = sh,
		offsetX = 0, offsetY = 0, repeatX = 'repeat', repeatY = 'none', pixelSnap } = options;
	if (!Number.isFinite(tileWidth) || tileWidth <= 0 || !Number.isFinite(tileHeight) || tileHeight <= 0) {
		throw new RangeError('Tile dimensions must be finite and positive.');
	}
	if (!(width > 0 && height > 0) || !Number.isFinite(width + height)) return;
	// Reduce large scroll offsets by a whole period. A mirrored pair has double the period.
	const phase = (offset: number, size: number, mode: ImageRepeat) =>
		mode === 'none' ? offset : offset % (mode === 'mirror' ? 2 * size : size);
	const dx = phase(offsetX, tileWidth, repeatX);
	const dy = phase(offsetY, tileHeight, repeatY);
	const firstX = repeatX === 'none' ? 0 : Math.floor(-dx / tileWidth);
	const firstY = repeatY === 'none' ? 0 : Math.floor(-dy / tileHeight);
	const endX = repeatX === 'none' ? 1 : Math.ceil((width - dx) / tileWidth);
	const endY = repeatY === 'none' ? 1 : Math.ceil((height - dy) / tileHeight);
	const edge = (value: number) => pixelSnap ? Math.round(value) : value;
	ctx.save();
	try {
		ctx.beginPath();
		ctx.rect(x, y, width, height);
		ctx.clip();
		for (let row = firstY; row < endY; row++) {
			const flipY = repeatY === 'mirror' && row % 2 !== 0;
			const top = edge(y + dy + row * tileHeight);
			const bottom = edge(y + dy + (row + 1) * tileHeight);
			for (let col = firstX; col < endX; col++) {
				const flipX = repeatX === 'mirror' && col % 2 !== 0;
				const left = edge(x + dx + col * tileWidth);
				const right = edge(x + dx + (col + 1) * tileWidth);
				ctx.save();
				try {
					if (flipX || flipY) ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
					ctx.drawImage(image, sx, sy, sw, sh, flipX ? -right : left, flipY ? -bottom : top,
						right - left, bottom - top);
				} finally {
					ctx.restore();
				}
			}
		}
	} finally {
		ctx.restore();
	}
}
