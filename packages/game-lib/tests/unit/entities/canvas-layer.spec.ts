import { Group, MirroredRepeatWrapping, NearestFilter, OrthographicCamera, RepeatWrapping, Scene, SRGBColorSpace, Sprite } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { GraphicsItem } from '../../../src/api/graphics';
import { createCanvasLayer } from '../../../src/lib/entities/canvas-layer';
import { createParallaxLayer } from '../../../src/lib/entities/parallax-layer';

function beforeRender(sprite: Sprite, camera: OrthographicCamera) {
	sprite.onBeforeRender(null!, new Scene(), camera, sprite.geometry, sprite.material, new Group());
}

describe('Canvas layers', () => {
	it('composes atlas crops, repeated tiles, frames and whole icons in one texture update', () => {
		const layer = createCanvasLayer({ width: 80, height: 40 });
		const image = document.createElement('canvas');
		const drawImage = vi.fn();
		layer.draw(ctx => {
			ctx.drawImage = drawImage;
			ctx.translate = vi.fn();
			ctx.scale = vi.fn();
		});
		const texture = (layer.group.children[0] as Sprite).material.map!;
		const version = texture.version;
		layer.setContent([
			{ type: 'image', image, source: [2, 8, 1, 8], x: 0, y: 8, width: 32, height: 16 },
			{ type: 'repeat', image, source: [4, 8, 16, 8], x: 0, y: 20, width: 32, height: 8, repeatX: 'mirror' },
			{ type: 'frame', image, frame: 5, columns: 4, width: 8, height: 8, x: 12, y: 4 },
			{ type: 'image', image, x: 44, y: 12, width: 16, height: 16 },
		]);
		expect(drawImage.mock.calls).toEqual([
			[image, 2, 8, 1, 8, 0, 8, 32, 16],
			[image, 4, 8, 16, 8, 0, 20, 16, 8],
			[image, 4, 8, 16, 8, -32, 20, 16, 8],
			[image, 8, 8, 8, 8, -4, -4, 8, 8],
			[image, 44, 12, 16, 16],
		]);
		expect(texture.version).toBe(version + 1);
	});

	it('fills a strip with a linear gradient spanning its own coordinates', () => {
		const layer = createCanvasLayer({ width: 64, height: 64 });
		const addColorStop = vi.fn();
		const gradient = { addColorStop };
		const makeGradient = vi.fn(() => gradient);
		let color: unknown;
		layer.draw(ctx => {
			ctx.createLinearGradient = makeGradient;
			ctx.fillRect = () => { color = ctx.fillStyle; };
		});
		const fill = { from: [0, 7], to: [0, 32], stops: [[0, '#00000000'], [1, '#123456']] } as const;
		layer.setContent([{ type: 'rect', x: 0, y: 7, width: 64, height: 42, fill }]);
		expect(makeGradient).toHaveBeenCalledWith(0, 7, 0, 32);
		expect(addColorStop.mock.calls).toEqual([[0, '#00000000'], [1, '#123456']]);
		expect(color).toBe(gradient);
	});

	it('draws a marker with a shadow, rounded border, and separately filled arrow', () => {
		const layer = createCanvasLayer({ width: 80, height: 40 });
		const output: unknown[] = [];
		layer.draw(ctx => {
			ctx.ellipse = (...args) => output.push(['ellipse', ...args]);
			ctx.roundRect = (...args) => output.push(['roundRect', ...args]);
			ctx.moveTo = (...args) => output.push(['move', ...args]);
			ctx.lineTo = (...args) => output.push(['line', ...args]);
			ctx.closePath = () => output.push(['close']);
			ctx.stroke = () => output.push(['stroke', ctx.strokeStyle, ctx.lineWidth]);
			ctx.fill = () => output.push(['fill', ctx.fillStyle]);
		});
		layer.setContent([
			{ type: 'ellipse', x: 20, y: 28, radiusX: 12, radiusY: 2, fill: '#000000' },
			{ type: 'rect', x: 5, y: 10, width: 30, height: 14, radius: 4, stroke: '#ffff00', strokeWidth: 2 },
			{ type: 'polygon', points: [[35, 12], [40, 16], [35, 20]], fill: '#ff0000', stroke: '#ffffff' },
		]);
		expect(output).toEqual([
			['ellipse', 20, 28, 12, 2, 0, 0, Math.PI * 2], ['fill', '#000000'],
			['roundRect', 5, 10, 30, 14, 4], ['stroke', '#ffff00', 2],
			['move', 35, 12], ['line', 40, 16], ['line', 35, 20], ['close'],
			['fill', '#ff0000'], ['stroke', '#ffffff', 1],
		]);
	});

	it('aligns a constrained label and restores the default alignment for the next label', () => {
		const layer = createCanvasLayer({ width: 80, height: 20 });
		const labels: unknown[] = [];
		layer.draw(ctx => {
			ctx.fillText = (...args) => labels.push([ctx.font, ctx.fillStyle, ctx.textAlign, ...args]);
		});
		layer.setContent([
			{ type: 'text', text: 'Pilot', x: 40, y: 15, font: '16px serif', fill: 'red', align: 'center', maxWidth: 30 },
			{ type: 'text', text: '1', x: 2, y: 15, font: '10px monospace', fill: 'white' },
		]);
		expect(labels).toEqual([
			['16px serif', 'red', 'center', 'Pilot', 40, 15, 30],
			['10px monospace', 'white', 'left', '1', 2, 15],
		]);
	});

	it('measures a label with the chosen font without requesting a new texture upload', () => {
		const layer = createCanvasLayer({ width: 40, height: 20 });
		layer.draw(ctx => {
			ctx.measureText = text => ({
				width: text === 'Gem' && ctx.font === '16px monospace' ? 29 : 0,
			}) as TextMetrics;
		});
		const texture = (layer.group.children[0] as Sprite).material.map!;
		const version = texture.version;
		expect(layer.measureText('Gem', '16px monospace')).toBe(29);
		expect(texture.version).toBe(version);
	});

	it('replaces the entire raster before applying the origin and paints items in order with independent opacity', () => {
		const layer = createCanvasLayer({ width: 80, height: 40 });
		const output: unknown[] = [];
		layer.draw(ctx => {
			ctx.clearRect = (...args) => output.push(['clear', ...args]);
			ctx.translate = (...args) => output.push(['translate', ...args]);
			ctx.fillRect = (...args) => output.push([ctx.fillStyle, ctx.globalAlpha, ...args]);
		});
		const items: readonly GraphicsItem[] = [
			{ type: 'rect', x: -4, y: 0, width: 7, height: 5, fill: '#ff0000', opacity: 0.25 },
			{ type: 'rect', x: -2, y: 1, width: 2, height: 2, fill: '#00ff00' },
		];
		layer.setContent(items, { originX: 4, originY: 3 }).setContent([]);
		expect(output).toEqual([
			['clear', 0, 0, 80, 40],
			['translate', 4, 3],
			['#ff0000', 0.25, -4, 0, 7, 5],
			['#00ff00', 1, -2, 1, 2, 2],
			['clear', 0, 0, 80, 40],
		]);
	});

	it('retains early drawing, separates display and raster size, and disposes each texture once', () => {
		const layer = createCanvasLayer({
			width: 80, height: 40, size: [8, 4], position: [5, 2, -1], pixelArt: true,
			visible: false, renderOrder: 6, depthWrite: false,
		});
		const paint = vi.fn((ctx: CanvasRenderingContext2D) => ctx.fillRect(0, 0, 1, 1));
		layer.draw(paint).setVisible(true);
		const sprite = layer.group.children[0] as Sprite;
		const map = sprite.material.map!;
		const version = map.version;
		const disposed = vi.spyOn(map, 'dispose');
		const materialDisposed = vi.spyOn(sprite.material, 'dispose');
		const frame = { me: layer, globals: {} };
		layer.create().nodeSetup(frame);
		expect(layer.group.children).toEqual([sprite]);
		expect(layer.group.visible).toBe(true);
		expect(layer.group.position.toArray()).toEqual([5, 2, -1]);
		expect(layer.colliderDesc).toBeUndefined();
		expect(sprite.scale.toArray()).toEqual([8, 4, 1]);
		expect(sprite.renderOrder).toBe(6);
		expect(sprite.material.depthWrite).toBe(false);
		expect(map.colorSpace).toBe(SRGBColorSpace);
		expect(map.generateMipmaps).toBe(false);
		expect(map.minFilter).toBe(NearestFilter);
		expect(map.magFilter).toBe(NearestFilter);
		expect(paint.mock.calls[0]![0].imageSmoothingEnabled).toBe(false);
		layer.setBounds(3, 4, 6, 8).resize(80, 40);
		expect(layer.group.position.toArray()).toEqual([3, 4, -1]);
		expect(sprite.scale.toArray()).toEqual([6, 8, 1]);
		expect(map.version).toBe(version);
		layer.draw(paint);
		expect(map.version).toBe(version + 1);
		expect(paint.mock.calls[1]![0]).toBe(paint.mock.calls[0]![0]);
		layer.resize(96, 48);
		expect(disposed).toHaveBeenCalledOnce();
		expect(materialDisposed).toHaveBeenCalledOnce();
		const replacement = layer.group.children[0] as Sprite;
		expect(replacement.scale.toArray()).toEqual([6, 8, 1]);
		const next = replacement.material.map!;
		expect(next.image).toMatchObject({ width: 96, height: 48 });
		const unload = vi.spyOn(next, 'dispose');
		layer.nodeDestroy(frame);
		expect(unload).toHaveBeenCalledOnce();
		expect(layer.group.children).toHaveLength(0);
		layer.create().nodeSetup(frame);
		expect(layer.group.children).toHaveLength(1);
		layer.draw(paint);
		expect(paint).toHaveBeenCalledTimes(3);
		layer.nodeDestroy(frame);
	});

	it('fits the committed camera zoom for screen-space artwork', () => {
		const camera = new OrthographicCamera(-8, 8, 6, -6);
		const layer = createCanvasLayer({ width: 320, height: 240, stickToViewport: true });
		layer.create().nodeSetup({ me: layer, globals: {}, camera: { camera } as any });
		const sprite = layer.group.children[0] as Sprite;
		expect(layer.group.parent).toBe(camera);
		expect(sprite.material.depthTest).toBe(false);
		beforeRender(sprite, camera);
		expect(sprite.scale.toArray()).toEqual([16, 12, 1]);
		camera.zoom = 2;
		beforeRender(sprite, camera);
		expect(sprite.scale.toArray()).toEqual([8, 6, 1]);
		layer.nodeDestroy({ me: layer, globals: {} });
		expect(camera.children).toHaveLength(0);
	});

	it('rejects an invalid resize before losing the previous artwork', () => {
		const layer = createCanvasLayer({ width: 16, height: 16 }).create();
		const original = layer.group.children[0];
		expect(() => layer.resize(-1, 32)).toThrow(RangeError);
		expect(layer.group.children[0]).toBe(original);
	});
});

describe('Parallax layers', () => {
	it('crops once and mirrors a scaled strip across the current horizontal view', () => {
		const image = document.createElement('canvas');
		const layer = createParallaxLayer({
			image, source: [20, 10, 100, 20], y: 64, z: -1.5, tileWidth: 200, tileHeight: 30,
			repeatX: 'mirror', factor: [0.35, 1], pixelSnap: true, pixelArt: true, renderOrder: -1,
		});
		const camera = new OrthographicCamera(-300, 300, 200, -200);
		const frame = { me: layer, globals: {} };
		layer.create().nodeSetup(frame);
		const sprite = layer.group!.children[0] as Sprite;
		const map = sprite.material.map!;
		expect(layer.colliderDesc).toBeUndefined();
		expect(sprite.frustumCulled).toBe(false);
		expect(sprite.renderOrder).toBe(-1);
		expect(map.image).toMatchObject({ width: 100, height: 20 });
		expect(map.wrapS).toBe(MirroredRepeatWrapping);
		const version = map.version;
		camera.position.x = 401;
		beforeRender(sprite, camera);
		expect(sprite.position.toArray()).toEqual([401, 49, -1.5]);
		expect(sprite.scale.toArray()).toEqual([600, 30, 1]);
		expect(map.repeat.toArray()).toEqual([3, 1]);
		expect(map.offset.x).toBeCloseTo((101 - Math.round(101 * 0.65)) / 200);
		camera.position.x = -51;
		camera.zoom = 2;
		beforeRender(sprite, camera);
		expect(map.repeat.x).toBeCloseTo(1.5);
		expect(map.offset.x).toBeCloseTo((-201 - Math.round(-201 * 0.65)) / 200);
		expect(map.version).toBe(version);
		const dispose = vi.spyOn(map, 'dispose');
		layer.nodeDestroy(frame);
		expect(dispose).toHaveBeenCalledOnce();
		expect(layer.group!.children).toHaveLength(0);
	});

	it('holds the horizontal screen offset while repeating vertically at world speed', () => {
		const layer = createParallaxLayer({
			image: document.createElement('canvas'), source: [0, 0, 16, 16], factor: [0, 1],
			x: 8, y: 80, tileWidth: 40, tileHeight: 50, repeatX: 'none', repeatY: 'repeat',
		});
		const camera = new OrthographicCamera(-100, 100, 80, -80);
		layer.create().nodeSetup({ me: layer, globals: {} });
		const sprite = layer.group!.children[0] as Sprite;
		const map = sprite.material.map!;
		expect(map.wrapT).toBe(RepeatWrapping);
		camera.position.set(300, 100, 10);
		beforeRender(sprite, camera);
		expect(sprite.position.x).toBe(300 - 100 + 8 + 20);
		expect(sprite.position.y).toBe(100);
		expect(map.repeat.y).toBeCloseTo(160 / 50);
		expect(map.offset.y).toBeCloseTo(1 + (20 - 80) / 50);
	});
});
