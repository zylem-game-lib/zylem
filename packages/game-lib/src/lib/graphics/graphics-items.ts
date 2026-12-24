import {
	drawRepeatedImage, drawSpriteFrame,
	type ImageRegion, type RepeatedImageOptions, type SpriteFrameOptions,
} from './canvas-images';

/** Raster size and sampling for a 2D graphic. @public */
export interface GraphicsSurfaceOptions {
	width: number;
	height: number;
	/** Keep hard edges when drawing and sampling the image. */
	pixelArt?: boolean;
	/** Allow transparent pixels. Default true. */
	alpha?: boolean;
}

export function checkDimensions(width: number, height: number) {
	if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
		throw new RangeError('Canvas dimensions must be positive integers.');
	}
}

export function createGraphicsSurface({ width, height, pixelArt, alpha = true }: GraphicsSurfaceOptions) {
	checkDimensions(width, height);
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d', { alpha });
	if (!ctx) throw new Error('Could not create a 2D canvas context.');
	ctx.imageSmoothingEnabled = !pixelArt;
	return { canvas, ctx };
}

/** Render a small static graphic once as a PNG data URL for an image or texture. @public */
export function graphicsToDataURL(options: GraphicsSurfaceOptions, items: readonly GraphicsItem[]): string {
	const { canvas, ctx } = createGraphicsSurface(options);
	drawGraphicsItems(ctx, items);
	return canvas.toDataURL();
}

/**
 * One item in a canvas layer, in raster pixels with Y increasing downwards.
 * Frames and ellipses use their centre, text uses its baseline, and other
 * rectangles and images use the top left. Opacity defaults to 1.
 * @public
 */
export type GraphicsItem = { opacity?: number } & (
	| ({
		fill?: string | {
			from: readonly [number, number];
			to: readonly [number, number];
			stops: readonly (readonly [number, string])[];
		};
		stroke?: string;
		strokeWidth?: number;
	} & (
		| { type: 'rect'; x: number; y: number; width: number; height: number; radius?: number }
		| { type: 'ellipse'; x: number; y: number; radiusX: number; radiusY: number }
		| { type: 'polygon'; points: readonly (readonly [number, number])[] }
	))
	| {
		type: 'text'; text: string; font: string; fill: string; x: number; y: number;
		align?: 'left' | 'center' | 'right'; maxWidth?: number;
	}
	| {
		type: 'image'; image: CanvasImageSource; source?: ImageRegion;
		x: number; y: number; width: number; height: number;
	}
	| ({ type: 'frame'; image: CanvasImageSource } & SpriteFrameOptions)
	| ({ type: 'repeat'; image: CanvasImageSource } & RepeatedImageOptions)
);

type Shape = Extract<GraphicsItem, { type: 'rect' | 'ellipse' | 'polygon' }>;

function drawShape(ctx: CanvasRenderingContext2D, shape: Shape) {
	if (typeof shape.fill === 'string') {
		ctx.fillStyle = shape.fill;
	} else if (shape.fill) {
		const { from, to, stops } = shape.fill;
		const gradient = ctx.createLinearGradient(...from, ...to);
		for (const [offset, color] of stops) gradient.addColorStop(offset, color);
		ctx.fillStyle = gradient;
	}
	// Pixel clusters can contain hundreds of solid rectangles. Avoid a path per pixel.
	if (shape.type === 'rect' && !shape.radius && !shape.stroke) {
		if (shape.fill) ctx.fillRect(shape.x, shape.y, shape.width, shape.height);
		return;
	}
	ctx.beginPath();
	switch (shape.type) {
		case 'rect':
			if (shape.radius) ctx.roundRect(shape.x, shape.y, shape.width, shape.height, shape.radius);
			else ctx.rect(shape.x, shape.y, shape.width, shape.height);
			break;
		case 'ellipse':
			ctx.ellipse(shape.x, shape.y, shape.radiusX, shape.radiusY, 0, 0, Math.PI * 2);
			break;
		case 'polygon':
			if (!shape.points.length) return;
			ctx.moveTo(...shape.points[0]);
			for (let i = 1; i < shape.points.length; i++) ctx.lineTo(...shape.points[i]);
			ctx.closePath();
			break;
	}
	if (shape.fill) ctx.fill();
	if (shape.stroke && (shape.strokeWidth ?? 1) > 0) {
		ctx.strokeStyle = shape.stroke;
		ctx.lineWidth = shape.strokeWidth ?? 1;
		ctx.stroke();
	}
}

export function drawGraphicsItems(ctx: CanvasRenderingContext2D, items: readonly GraphicsItem[]) {
	for (const item of items) {
		ctx.globalAlpha = item.opacity ?? 1;
		switch (item.type) {
			case 'image':
				if (item.source) ctx.drawImage(item.image, ...item.source, item.x, item.y, item.width, item.height);
				else ctx.drawImage(item.image, item.x, item.y, item.width, item.height);
				break;
			case 'frame':
				drawSpriteFrame(ctx, item.image, item);
				break;
			case 'repeat':
				drawRepeatedImage(ctx, item.image, item);
				break;
			case 'text':
				ctx.font = item.font;
				ctx.fillStyle = item.fill;
				ctx.textAlign = item.align ?? 'left';
				if (item.maxWidth === undefined) ctx.fillText(item.text, item.x, item.y);
				else ctx.fillText(item.text, item.x, item.y, item.maxWidth);
				break;
			case 'rect':
			case 'ellipse':
			case 'polygon':
				drawShape(ctx, item);
				break;
		}
	}
}
