import { describe, expect, it, vi } from 'vitest';
import { Object3D, Texture, TextureLoader } from 'three';

import { EntityThumbnailCache } from '../../../src/lib/debug/entity-thumbnail';
import { createSprite } from '../../../src/lib/entities/sprite';

/**
 * Exercise the cache's scheduling and eviction without touching WebGPU by
 * stubbing the private `render` step with a resolved fake result.
 */
function createCache(options?: {
	maxEntries?: number;
	onRenderStart?: () => void;
	onRenderEnd?: () => void;
}): EntityThumbnailCache {
	const cache = new EntityThumbnailCache(8, options?.maxEntries ?? 256);
	// A renderer must be present for `ensure` to schedule work.
	cache.setRenderer({} as any);
	(cache as any).render = async (uuid: string) => {
		options?.onRenderStart?.();
		await Promise.resolve();
		options?.onRenderEnd?.();
		return {
			uuid,
			dataUrl: `data:image/png;base64,${uuid}`,
			bounds: { width: 1, height: 1, depth: 1 },
		};
	};
	return cache;
}

describe('EntityThumbnailCache', () => {
	it('renders one thumbnail at a time', async () => {
		let active = 0;
		let peak = 0;
		const cache = createCache({
			onRenderStart: () => {
				active += 1;
				peak = Math.max(peak, active);
			},
			onRenderEnd: () => {
				active -= 1;
			},
		});

		await Promise.all(
			Array.from({ length: 8 }, (_, i) =>
				cache.ensure(`e${i}`, new Object3D()),
			),
		);

		expect(peak).toBe(1);
		expect(cache.cacheSize).toBe(8);
	});

	it('evicts least-recently-used entries beyond the cap', async () => {
		const cache = createCache({ maxEntries: 3 });

		for (const uuid of ['a', 'b', 'c']) {
			await cache.ensure(uuid, new Object3D());
		}
		// Reading 'a' makes 'b' the least recently used.
		cache.get('a');
		await cache.ensure('d', new Object3D());

		expect(cache.cacheSize).toBe(3);
		expect(cache.get('b')).toBeNull();
		expect(cache.get('a')).not.toBeNull();
		expect(cache.get('d')).not.toBeNull();
	});

	it('sheds the oldest requests when the queue overflows', async () => {
		const cache = createCache();
		const results = await Promise.all(
			Array.from({ length: 40 }, (_, i) =>
				cache.ensure(`e${i}`, new Object3D()),
			),
		);

		// The queue caps at 32, so the earliest requests resolve to null
		// instead of piling up work the game can never drain.
		expect(results.filter((r) => r === null).length).toBeGreaterThan(0);
		expect(cache.pendingCount).toBe(0);
	});

	it('keeps a stage of catalog actors through bursts of transient entities with both queues bounded', async () => {
		const cache = createCache();
		const actors = Array.from({ length: 43 }, (_, i) =>
			cache.ensure(`actor${i}`, new Object3D(), { catalog: true }),
		);
		const ordinary = Array.from({ length: 100 }, (_, i) => cache.ensure(`fx${i}`, new Object3D()));
		expect((await Promise.all(actors)).every(Boolean)).toBe(true);
		expect((await Promise.all(ordinary)).filter(Boolean)).toHaveLength(32);

		const overflow = Array.from({ length: 300 }, (_, i) =>
			cache.ensure(`spawn${i}`, new Object3D(), { catalog: true }),
		);
		expect(cache.pendingCount).toBeLessThan(300);
		await Promise.all(overflow);
		expect(cache.pendingCount).toBe(0);
	});

	it('returns the cached entry without re-rendering', async () => {
		const onRenderStart = vi.fn();
		const cache = createCache({ onRenderStart });

		await cache.ensure('a', new Object3D());
		await cache.ensure('a', new Object3D());

		expect(onRenderStart).toHaveBeenCalledTimes(1);
	});

	it('drops a queued render when the entity is invalidated', async () => {
		const cache = createCache();
		const first = cache.ensure('a', new Object3D());
		const second = cache.ensure('b', new Object3D());
		cache.invalidate('b');

		await expect(first).resolves.not.toBeNull();
		await expect(second).resolves.toBeNull();
	});

	it('discards a removed actor during readback without dropping its replacement', async () => {
		const cache = createCache();
		const stale = cache.ensure('a', new Object3D(), { catalog: true });
		cache.invalidate('a');
		const fresh = cache.ensure('a', new Object3D(), { catalog: true });
		await expect(stale).resolves.toBeNull();
		await expect(fresh).resolves.not.toBeNull();
		expect(cache.get('a')).toBe(await fresh);
	});

	it('renders only loaded sprite sheets, without blocking other previews or reviving removed actors', async () => {
		const finishes = new Map<string, (success: boolean) => void>();
		const loader = vi.spyOn(TextureLoader.prototype, 'load').mockImplementation((url, ready, _, failed) => {
			const texture = new Texture();
			finishes.set(url, (success) => {
				if (!success) return failed?.(new Event('error'));
				texture.image = document.createElement('canvas');
				ready?.(texture);
			});
			return texture;
		});
		try {
			const onRenderStart = vi.fn();
			const cache = createCache({ onRenderStart });
			const request = (file: string) => {
				const sprite = createSprite({ sheet: { file, columns: 2, rows: 1, frames: ['idle', 'jump'] } });
				sprite.create();
				return cache.ensure(file, sprite.group, { catalog: true });
			};
			const hero = request('hero');
			const missing = request('missing');
			const stale = request('removed');
			cache.invalidate('removed');
			expect(onRenderStart).not.toHaveBeenCalled();
			await expect(cache.ensure('box', new Object3D())).resolves.not.toBeNull();
			finishes.get('hero')!(true);
			finishes.get('missing')!(false);
			finishes.get('removed')!(true);
			await expect(hero).resolves.not.toBeNull();
			await expect(missing).resolves.toBeNull();
			await expect(stale).resolves.toBeNull();
			expect(onRenderStart).toHaveBeenCalledTimes(2);
			expect(cache.pendingCount).toBe(0);
		} finally {
			loader.mockRestore();
		}
	});
});
