import {
	NearestFilter, RenderObjectRefreshType, Scene, Sprite, SpriteNodeMaterial, WebGPURenderer, WGSLNodeBuilder,
} from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { createSprite } from '../../../src/lib/entities/sprite';
import { createPaletteSwap, type SpriteColorShader } from '../../../src/lib/graphics/sprite-color';

// Exercise Three's refresh decision. UV offsets alone can look correct while the
// renderer still shows a previous frame after the sprite stops moving.
function renderedFrame() {
	const frames = ['walk1', 'walk2', 'walk3', 'howl', 'carry1', 'carry2', 'carry3', 'hold'];
	const sprite = createSprite({ sheet: { file: '/atlas.png', columns: 4, rows: 2, frames } }).create();
	const object = sprite.group!.children[0] as Sprite;
	const map = object.material.map!;
	const renderer = new WebGPURenderer({ canvas: document.createElement('canvas') });
	const builder = new WGSLNodeBuilder(object, renderer);
	const observer = new SpriteNodeMaterial().setupObserver(builder);
	if (!('needsRefresh' in observer) || typeof observer.needsRefresh !== 'function') {
		throw new Error('Missing Three.js material refresh observer');
	}
	const needsRefresh = observer.needsRefresh.bind(observer);
	const draw = {
		object, material: object.material, geometry: object.geometry, renderer, scene: new Scene(),
		context: { width: 1024, height: 576 }, lightsNode: { getBuiltinLights: () => [] },
		_geometries: { attributes: { disposeVersion: 0 } }, bundle: null,
	};
	let shown: string | undefined;
	let renderId = 0;
	return (frame: string, dx: number) => {
		sprite.setSprite(frame);
		object.position.x += dx;
		object.updateMatrixWorld();
		if (needsRefresh(draw, { renderer, renderId: ++renderId }) === RenderObjectRefreshType.FULL) {
			shown = frames[(1 - 2 * map.offset.y) * 4 + 4 * map.offset.x];
		}
		expect(shown).toBe(frame);
	};
}

describe('Sprite sheet refresh', () => {
	it('returns to the previous holding pose after a same-facing walk', () => {
		const draw = renderedFrame();
		draw('hold', 0);
		draw('hold', 0);
		draw('carry1', 1);
		draw('carry2', 1);
		draw('carry3', 1);
		draw('hold', 0);
		draw('hold', 0);
	});

	it('shows the fourth frame every time a trot stops for a howl', () => {
		const draw = renderedFrame();
		for (let cycle = 0; cycle < 3; cycle++) {
			for (let tick = 0; tick < 13; tick++) draw('walk' + (1 + Math.floor(tick / 6)), 1.3 / 60);
			for (let tick = 0; tick < 51; tick++) draw('howl', 0);
		}
	});
});

describe('Sprite colors', () => {
	it.each([
		{ images: [{ name: 'idle', file: '/idle.png' }] },
		{ sheet: { file: '/atlas.png', columns: 1, rows: 1, frames: ['idle'] } },
	])('releases the sprite material and texture on unload', options => {
		const sprite = createSprite({ ...options, colorShader: rgb => rgb.bgr }).create();
		const { material } = sprite.group!.children[0] as Sprite;
		const disposeMaterial = vi.spyOn(material, 'dispose');
		const disposeTexture = vi.spyOn(material.map!, 'dispose');
		sprite.nodeDestroy({ me: sprite, globals: {} });
		expect(disposeMaterial).toHaveBeenCalledOnce();
		expect(disposeTexture).toHaveBeenCalledOnce();
	});

	it('updates every image without resetting the visible frame or affecting a clone', () => {
		const sprite = createSprite({
			images: [
				{ name: 'idle', file: '/idle.png', filter: 'nearest' },
				{ name: 'walk', file: '/walk.png', filter: 'nearest' },
			],
			colorShader: rgb => rgb.bgr,
			renderOrder: 4, depthWrite: false,
		}).create();
		const frames = sprite.group!.children as Sprite[];
		const maps = frames.map(frame => frame.material.map!);
		const clone = sprite.clone().create();
		const other = (clone.group!.children[1] as Sprite).material as SpriteNodeMaterial;
		const original = other.colorNode;
		expect(original).toBeTruthy();
		sprite.setSprite('walk');
		sprite.setFlipX(true);
		const tint: SpriteColorShader = rgb => rgb.mul(0.5);
		expect(sprite.setColorShader(tint)).toBe(sprite);
		for (const [i, frame] of frames.entries()) {
			expect(frame.visible).toBe(i === 1);
			expect(frame.material.map).toBe(maps[i]);
			expect(frame.material.map!.repeat.x).toBe(-1);
			expect(frame.material.map!.minFilter).toBe(NearestFilter);
			expect(frame.material.map!.generateMipmaps).toBe(false);
			expect(frame.renderOrder).toBe(4);
			expect(frame.material.depthWrite).toBe(false);
			expect((frame.material as SpriteNodeMaterial).colorNode).not.toBe(original);
		}
		expect(other.colorNode).toBe(original);
		expect(sprite.clone().options.colorShader).toBe(tint);
		sprite.setColorShader(null);
		expect(sprite.clone().options.colorShader).toBeNull();
		expect(other.colorNode).toBe(original);
	});
});

describe('createPaletteSwap', () => {
	it('accepts six-digit sRGB pairs and catches invalid keys and values at authoring time', () => {
		expect(() => createPaletteSwap({ '#FFab01': '#22BB33' })).not.toThrow();
		for (const invalid of ['fff', '#abc', 'blue', '0x112233', '#10203044', '#gg0000']) {
			expect(() => createPaletteSwap({ [invalid]: '#112233' })).toThrow(/#RRGGBB/);
			expect(() => createPaletteSwap({ '#112233': invalid })).toThrow(/#RRGGBB/);
		}
	});
});
