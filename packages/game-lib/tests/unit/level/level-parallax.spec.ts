import { Group, MirroredRepeatWrapping, NearestFilter, OrthographicCamera, PerspectiveCamera, Scene, Sprite, type Camera } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LevelDocument, LevelParallaxLayer } from '@zylem/bridge';
import * as artwork from '../../../src/lib/graphics/canvas-images';
import { stageVisualState } from '../../../src/lib/graphics/visual-readiness';
import { LevelSession } from '../../../src/lib/level/level-session';
import type { ZylemStage } from '../../../src/lib/stage/zylem-stage';

const sky: LevelParallaxLayer = {
	id: 'sky', name: 'Sky', image: '/sky.png', x: 5, y: -2, tileWidth: 40, tileHeight: 12,
	factorX: 0.5, factorY: 0, repeatX: 'repeat', repeatY: 'none', opacity: 0.7, visible: true,
};
const hills: LevelParallaxLayer = { ...sky, id: 'hills', name: 'Hills', factorX: 1, repeatX: 'mirror' };

function level(...parallaxLayers: LevelParallaxLayer[]): LevelDocument {
	return { version: 2, solids: [], doodads: [], entities: [], parallaxLayers };
}

function setup() {
	const scene = new Scene();
	const publishNotice = vi.fn();
	const load = vi.spyOn(artwork, 'loadImage').mockResolvedValue(new Image(40, 12));
	const session = new LevelSession({
		getScene: () => scene,
		cameraId: () => 'editor:front',
		viewDirection: () => ({ x: 0, y: 0, z: -1 }),
		camera: () => null,
		viewport: () => null,
		physicsHit: () => null,
		spawnZone: async () => null,
		spawnHulls: () => null,
		spawnTerrain: () => null,
		detach: vi.fn(),
		despawnBody: vi.fn(),
		publishGesture: vi.fn(),
		publishSelect: vi.fn(),
		publishNotice,
	});
	function edit(document: LevelDocument) {
		session.sync({
			document, authoringDimension: '2d', activeLayer: 'solid', hiddenLayers: [], selectedIds: [], placement: null,
		});
		return session.whenReady();
	}
	return { scene, session, edit, load, publishNotice };
}

function render(sprite: Sprite, camera: Camera) {
	camera.updateMatrixWorld();
	sprite.onBeforeRender(null!, new Scene(), camera, sprite.geometry, sprite.material, new Group());
}

afterEach(() => vi.restoreAllMocks());

describe('Level parallax', () => {
	it('projects each layer independently on a panned and zoomed front view, without leaking into other views', async () => {
		const { scene, edit, session, load } = setup();
		await edit(level(sky, hills));
		const far = scene.getObjectByName('Sky') as Sprite;
		const near = scene.getObjectByName('Hills') as Sprite;
		expect(load).toHaveBeenCalledTimes(1);
		expect(far.material.map!.image).toBe(near.material.map!.image);
		expect(far.material.map!.magFilter).toBe(NearestFilter);
		expect(near.material.map!.wrapS).toBe(MirroredRepeatWrapping);
		expect(far.renderOrder).toBeLessThan(near.renderOrder);
		expect(near.renderOrder).toBeLessThan(0);
		const camera = new OrthographicCamera(-50, 50, 40, -40);
		camera.position.set(70, 20, 10);
		camera.zoom = 2;
		render(far, camera);
		render(near, camera);
		expect(far.position.toArray()).toEqual([70, 32, -1]);
		expect(far.scale.toArray()).toEqual([50, 12, 1]);
		expect(far.material.map!.offset.x).toBeCloseTo(17.5 / 40);
		expect(near.material.map!.offset.x).toBe(1);
		render(far, new PerspectiveCamera());
		expect(far.material.opacity).toBe(0);
		camera.rotation.y = Math.PI / 2;
		render(far, camera);
		expect(far.material.opacity).toBe(0);
		camera.rotation.y = 0;
		render(far, camera);
		expect(far.material.opacity).toBe(sky.opacity);
		session.dispose();
	});

	it('reuses textures across edits and play, stays behind tile layers, and disposes on hide, removal and close', async () => {
		const { scene, edit, session, load } = setup();
		await edit(level(sky, hills));
		const far = scene.getObjectByName('Sky') as Sprite;
		const near = scene.getObjectByName('Hills') as Sprite;
		const map = far.material.map!;
		const version = map.version;
		const dispose = vi.spyOn(map, 'dispose');
		const remove = vi.spyOn(near.material, 'dispose');
		const updated = level(hills, { ...sky, opacity: 0.25, factorY: 0.75, repeatY: 'repeat' });
		updated.tilemap = {
			source: 'map', pixelsPerUnit: 16, tileWidth: 16, tileHeight: 16,
			renderOrder: 'right-down', atlases: [], collision: [],
			layers: [{ name: 'Ground', width: 1, height: 1, cells: [0], order: -20,
				offset: { x: 0, y: 0 }, visible: true, opacity: 1, tint: '#ffffff' }],
		};
		await edit(updated);
		expect(map.version).toBeGreaterThan(version);
		const rewrapped = map.version;
		session.play(updated);
		await session.whenReady();
		expect(load).toHaveBeenCalledTimes(1);
		expect(scene.getObjectByName('Sky')).toBe(far);
		expect(far.material.map).toBe(map);
		expect(map.version).toBe(rewrapped);
		expect(far.renderOrder).toBeLessThan(-20);
		expect(near.renderOrder).toBeLessThan(far.renderOrder);
		render(far, new OrthographicCamera(-10, 10, 10, -10));
		expect(far.material.opacity).toBe(0.25);
		expect(map.offset.y).toBeCloseTo(1 + (-10 - 0.5) / 12);
		await edit(level({ ...sky, visible: false }));
		expect(dispose).toHaveBeenCalledOnce();
		expect(remove).toHaveBeenCalledOnce();
		expect(scene.getObjectByName('Sky')).toBeUndefined();
		await edit(level(sky));
		const next = scene.getObjectByName('Sky') as Sprite;
		const close = vi.spyOn(next.material.map!, 'dispose');
		session.dispose();
		expect(close).toHaveBeenCalledOnce();
		expect(scene.getObjectByName('level-parallax')).toBeUndefined();
	});

	it('reports a bad image once while the other layers remain usable', async () => {
		const { scene, edit, session, publishNotice, load } = setup();
		load.mockRejectedValueOnce(new Error('decode failed'));
		const doc = level({ ...sky, image: '/missing.png' }, hills);
		await edit(doc);
		await edit(doc);
		expect(publishNotice).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Sky'));
		expect(scene.getObjectByName('Sky')).toBeUndefined();
		expect(scene.getObjectByName('Hills')).toBeInstanceOf(Sprite);
		expect(session.isActive).toBe(true);
		const stage = { scene: { scene }, entityDelegate: { childrenMap: new Map() } } as ZylemStage;
		expect(stageVisualState(stage)).toBe('failed');
		await edit(level(hills));
		expect(stageVisualState(stage)).toBe('ready');
		session.dispose();
	});

	it('ignores an obsolete image when the layer source changes and ignores failures after close', async () => {
		const { scene, edit, session, publishNotice, load } = setup();
		let resolve!: (value: HTMLImageElement) => void;
		let reject!: () => void;
		load.mockReturnValueOnce(new Promise(done => { resolve = done; }));
		const first = edit(level(sky));
		await edit(level({ ...sky, image: 'data:image/png;base64,AAAA', name: 'Replacement' }));
		resolve(new Image());
		await first;
		expect(scene.getObjectByName('Sky')).toBeUndefined();
		expect(scene.getObjectByName('Replacement')).toBeInstanceOf(Sprite);
		load.mockReturnValueOnce(new Promise((_done, fail) => { reject = fail; }));
		const last = edit(level(sky));
		session.close();
		reject();
		await expect(last).rejects.toMatchObject({ name: 'AbortError' });
		expect(publishNotice).not.toHaveBeenCalled();
		expect(scene.getObjectByName('level-parallax')).toBeUndefined();
		session.dispose();
	});
});
