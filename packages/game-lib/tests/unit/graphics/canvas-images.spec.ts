import { ImageLoader } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { drawRepeatedImage, drawSpriteFrame, loadImage } from '../../../src/lib/graphics/canvas-images';
import { graphicsToDataURL } from '../../../src/lib/graphics/graphics-items';

function drawing() {
	const image = document.createElement('canvas');
	const ctx = image.getContext('2d')!;
	const draw = vi.spyOn(ctx, 'drawImage');
	const scale = ctx.scale = vi.fn();
	const translate = ctx.translate = vi.fn();
	const rotate = ctx.rotate = vi.fn();
	return { image, ctx, draw, scale, translate, rotate };
}

afterEach(() => vi.restoreAllMocks());

it('bakes a pixel-art atlas crop into a reusable PNG URL at the requested size', () => {
	const { image, ctx, draw } = drawing();
	const canvas2D: { getContext(type: '2d'): CanvasRenderingContext2D | null } = HTMLCanvasElement.prototype;
	vi.spyOn(canvas2D, 'getContext').mockReturnValue(ctx);
	const url = 'data:image/png;base64,example';
	const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
		expect([this.width, this.height]).toEqual([24, 24]);
		return url;
	});
	expect(graphicsToDataURL({ width: 24, height: 24, pixelArt: true }, [
		{ type: 'image', image, source: [128, 0, 64, 64], x: 0, y: 0, width: 24, height: 24 },
	])).toBe(url);
	expect(ctx.imageSmoothingEnabled).toBe(false);
	expect(draw).toHaveBeenCalledWith(image, 128, 0, 64, 64, 0, 0, 24, 24);
	expect(draw).toHaveBeenCalledBefore(encode);
});

it('returns only decoded images and permits retry after failure', async () => {
	const image = new Image();
	image.decode = vi.fn().mockRejectedValueOnce(new Error('decode failed')).mockResolvedValue(undefined);
	const loader = vi.spyOn(ImageLoader.prototype, 'loadAsync').mockResolvedValue(image);
	await expect(loadImage('/sheet.png')).rejects.toThrow('decode failed');
	await expect(loadImage('/sheet.png')).resolves.toBe(image);
	expect(loader).toHaveBeenCalledTimes(2);
});

it('centers the chosen frame and applies rotation in the mirrored coordinate system', () => {
	const { ctx, image, draw, scale, translate, rotate } = drawing();
	drawSpriteFrame(ctx, image, {
		frame: 7, columns: 4, width: 128, height: 96, x: 34, y: 71, scale: 1.25, flipX: true, rotation: 0.3,
	});
	expect(translate).toHaveBeenCalledWith(34, 71);
	expect(scale).toHaveBeenCalledWith(-1.25, 1.25);
	expect(rotate).toHaveBeenCalledWith(0.3);
	expect(translate).toHaveBeenCalledBefore(scale);
	expect(scale).toHaveBeenCalledBefore(rotate);
	expect(rotate).toHaveBeenCalledBefore(draw);
	expect(draw).toHaveBeenCalledWith(image, 384, 96, 128, 96, -64, -48, 128, 96);
});

it('mirrors the preceding tile across both sides of zero and keeps shifted water rows intact', () => {
	const { ctx, image, draw, scale } = drawing();
	const clip = vi.spyOn(ctx, 'rect');
	const strip = {
		source: [0, 144, 32, 14], x: 0, y: 143, width: 52, height: 14, repeatX: 'mirror',
	} as const;
	for (const offsetX of [5, 69, -59]) {
		draw.mockClear();
		scale.mockClear();
		drawRepeatedImage(ctx, image, { ...strip, offsetX });
		expect(clip).toHaveBeenCalledWith(0, 143, 52, 14);
		expect(draw).toHaveBeenCalledTimes(3);
		expect(draw.mock.calls.map(args => args.slice(5))).toEqual([
			[-5, 143, 32, 14], [5, 143, 32, 14], [-69, 143, 32, 14],
		]);
		expect(scale.mock.calls).toEqual([[-1, 1], [-1, 1]]);
	}
});

it('snaps adjacent tile edges without gaps and rejects empty tiles', () => {
	const { image, ctx, draw, scale } = drawing();
	const block = {
		source: [2, 1, 4, 4], x: 0, y: 0, width: 21, height: 12,
		tileWidth: 10.5, tileHeight: 6, repeatY: 'mirror', pixelSnap: true,
	} as const;
	drawRepeatedImage(ctx, image, block);
	expect(draw.mock.calls.map(args => args.slice(5))).toEqual([
		[0, 0, 11, 6], [11, 0, 10, 6], [0, -12, 11, 6], [11, -12, 10, 6],
	]);
	expect(scale.mock.calls).toEqual([[1, -1], [1, -1]]);
	expect(() => drawRepeatedImage(ctx, image, { ...block, tileWidth: 0 })).toThrow(RangeError);
});
