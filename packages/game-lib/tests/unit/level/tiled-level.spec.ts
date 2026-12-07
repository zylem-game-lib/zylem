import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Group, Mesh, Scene, Texture } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LevelDocument } from '@zylem/bridge';
import { assetManager } from '../../../src/lib/core/asset-manager';
import { loadTiledLevel, parseTiledLevel, preloadTiledLevel } from '../../../src/lib/level/tiled-level';
import { atlasFor, cellPoint } from '../../../src/lib/level/tiled-format';
import { buildTilemapVisual, tilemapCollision } from '../../../src/lib/level/tilemap-play';
import { createLevelActor } from '../../../src/lib/level/catalog-placement';
import { createBox } from '../../../src/lib/entities/primitives/box';
import { registerEntityType } from '../../../src/lib/entities/entity-registry';
import { registerSwatchSource } from '../../../src/lib/entities/editor/swatch-registry';
import { Platformer2DBehavior } from '@zylem/behaviors/action/platform';
import { CooldownBehavior } from '@zylem/behaviors/mechanics';
import { LevelSession, type LevelSessionHost } from '../../../src/lib/level/level-session';

const fixturePath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../showcase/public/maps/foundry');
const base = pathToFileURL(fixturePath + '/');
const mapUrl = new URL('map.tmj', base).href;
const read = (url: string) => JSON.parse(readFileSync(new URL(url), 'utf8'));
const cleanups: (() => void)[] = [];
afterEach(() => { for (const remove of cleanups.splice(0)) remove(); vi.restoreAllMocks(); });

function fixture(change?: (map: ReturnType<typeof read>) => void) {
	const json = vi.spyOn(assetManager, 'loadJSON').mockImplementation(async url => {
		const data = read(url);
		if (url === mapUrl) change?.(data);
		return data;
	});
	return { json, document: loadTiledLevel(mapUrl) };
}

describe('Tiled JSON import', () => {
	it('produces the same native document from decoded project files and resolves assets against their owning files', async () => {
		const map = read(mapUrl);
		const readTileset = vi.fn(async (url: string) => read(url));
		const parsed = await parseTiledLevel(map, { source: mapUrl, readTileset });
		expect(parsed).toEqual(await fixture().document);
		expect(readTileset).toHaveBeenCalledWith(new URL('tiles/foundry.tsj', base).href);

		map.layers[2].objects[0].properties.push({ name: 'portrait', type: 'file', value: 'art/entry.png' });
		const project = await parseTiledLevel(map, {
			source: mapUrl, readTileset,
			resolveAsset: url => '/api/assets/' + url.slice(base.href.length) + '/raw',
		});
		expect(project.tilemap!.atlases[0]!.image).toBe('/api/assets/art/foundry.png/raw');
		expect(project.entities.find(e => e.name === 'entry')!.props.portrait).toBe('/api/assets/art/entry.png/raw');
		expect(project.tilemap!.layers).toEqual(parsed.tilemap!.layers);
		expect(project.tilemap!.atlases[0]!.collision).toEqual(parsed.tilemap!.atlases[0]!.collision);
		await expect(parseTiledLevel({ version: 2, entities: [] }, { source: mapUrl })).rejects.toThrow(/Tiled JSON map/);
	});

	it('prefetches map and tileset files and defers cell conversion until entry', async () => {
		const json = vi.spyOn(assetManager, 'loadJSON').mockImplementation(async url => {
			const data = read(url);
			if (url === mapUrl) data.layers[1].data = 'not an array';
			return data;
		});
		await preloadTiledLevel(mapUrl);
		expect(json.mock.calls.map(([url]) => url)).toEqual([mapUrl, new URL('tiles/foundry.tsj', base).href]);
		await expect(loadTiledLevel(mapUrl)).rejects.toThrow(/JSON tile arrays/);
	});

	it('resolves external atlases, world poses, markers, typed behavior overrides and native JSON round trips', async () => {
		const { json, document } = fixture();
		const level = await document;
		expect(json.mock.calls.map(([url]) => url)).toEqual([mapUrl, new URL('tiles/foundry.tsj', base).href]);
		expect(level.tilemap!.atlases[0]!.image).toBe(new URL('art/foundry.png', base).href);
		expect(JSON.parse(JSON.stringify(level))).toEqual(level);
		expect(level.entities.find(p => p.name === 'entry')?.pose.position).toEqual({ x: 2.5, y: -8.25, z: 0 });
		const hopper = level.entities.find(p => p.name === 'high-hopper')!;
		expect(hopper.pose.position).toEqual({ x: 19.25, y: -8.5, z: 0 });
		expect(hopper.catalog?.behaviors).toContainEqual({ source: 'Platformer2DBehavior', enabled: true, props: { jumpForce: 9 } });
		expect(hopper.props).toEqual({ color: '#fff5c66f' });
		expect(level.entities.find(p => p.name === 'checkpoint')?.props.size).toEqual({ x: 1.25, y: 2, z: 1 });
	});

	it('supports embedded and multiple tilesets, group styling, object references and file-valued properties', async () => {
		const { document } = fixture(map => {
			const second = read(new URL('tiles/foundry.tsj', base).href);
			map.tilesets.push({ ...second, firstgid: 65, image: 'art/foundry.png' });
			Object.assign(map.layers[0], { offsetx: 4, offsety: 6, visible: false, opacity: 0.5, tintcolor: '#80ffcc88' });
			map.layers[0].layers[0].data[0] = 65;
			map.layers[2].objects[0].properties.push({ name: 'destination', type: 'object', value: 2 }, { name: 'icon', type: 'file', value: 'art/foundry.png' });
		});
		const level = await document;
		expect(level.tilemap!.layers[0]).toMatchObject({ offset: { x: 4, y: 6 }, visible: false, tint: '#ffcc88' });
		expect(level.tilemap!.layers[0]!.opacity).toBeCloseTo(0.5 * 128 / 255);
		expect(atlasFor(level.tilemap!.atlases, 0x80000041)?.firstGid).toBe(65);
		expect(level.entities[0]!.props).toMatchObject({ destination: 'tiled-2', icon: new URL('art/foundry.png', base).href });
	});

	it('rejects unsupported formats and invalid GIDs with source context', async () => {
		await expect(fixture(map => { map.layers[1].data[0] = 54; }).document).rejects.toThrow(/map.tmj\/Platforms.*54/);
		await expect(fixture(map => { map.infinite = true; }).document).rejects.toThrow(/finite orthogonal/);
		await expect(fixture(map => { map.layers[1].data = 'AA=='; }).document).rejects.toThrow(/JSON tile arrays/);
		await expect(fixture(map => {
			map.layers[2].objects[0].properties.push({ name: 'target', type: 'object', value: 99 });
		}).document).rejects.toThrow(/entry.*target.*99/);
	});

	it('mirrors the slope hull with its tile and keeps hidden one-way platforms in physics', async () => {
		const level = await fixture(map => { map.layers[1].visible = false; }).document;
		const colliders = tilemapCollision(level.tilemap!).flat();
		const slopes = colliders.flatMap(c => c.shape.type === 'convexHull' ? [Array.from(c.shape.vertices)] : []);
		expect(slopes).toContainEqual([6, -8, -0.5, 6, -8, 0.5, 5, -9, -0.5, 5, -9, 0.5, 6, -9, -0.5, 6, -9, 0.5]);
		expect(colliders.some(c => c.shape.type === 'box' && c.shape.oneWay && c.offset?.[1] === -6.5)).toBe(true);
	});

	it('transforms all eight flip combinations about the lower-left anchor of a non-square tile', async () => {
		const atlas = { ...(await fixture().document).tilemap!.atlases[0]!, width: 6, height: 4 };
		const expected = [[1, 7], [5, 7], [1, 9], [5, 9], [1, 5], [3, 5], [1, 9], [3, 9]];
		const p = { x: 1, y: 1 };
		for (let i = 0; i < 8; i++) {
			const flags = (i & 1 ? 0x80000000 : 0) + (i & 2 ? 0x40000000 : 0) + (i & 4 ? 0x20000000 : 0);
			const { x, y } = cellPoint(p, atlas, flags + 1, 0, 10);
			expect([x, y]).toEqual(expected[i]);
		}
	});

	it('builds chunk meshes and merged solid bodies and leaves the shared texture usable on close', async () => {
		const level = await fixture().document;
		const map = level.tilemap!, layer = map.layers[0]!;
		map.layers = [{ ...layer, width: 64, height: 32, cells: Array(64 * 32).fill(1) }];
		map.collision = [];
		const shared = new Texture();
		const dispose = vi.spyOn(shared, 'dispose');
		vi.spyOn(assetManager, 'loadTexture').mockResolvedValue(shared);
		expect(tilemapCollision(map).map(c => c.map(v => v.shape))).toEqual([
			[{ type: 'box', halfExtents: [16, 16, 0.5] }], [{ type: 'box', halfExtents: [16, 16, 0.5] }],
		]);
		const visual = await buildTilemapVisual(map);
		expect(visual.root.children).toHaveLength(2);
		expect((visual.root.children[0] as Mesh).geometry.getAttribute('position').count).toBe(32 * 32 * 4);
		visual.dispose();
		expect(dispose).not.toHaveBeenCalled();
	});

	it('uses the same registered factory and per-instance behavior defaults for a native document', async () => {
		const level = await fixture().document;
		const colors: unknown[] = [];
		cleanups.push(registerEntityType({ id: 'foundry-hopper', label: 'Hopper', create: ({ position, props }) => {
			colors.push(props.color);
			const box = createBox({ position });
			box.use(Platformer2DBehavior, { jumpForce: 5, gravity: 3 });
			return box;
		} }), registerSwatchSource({ kind: 'behavior', id: 'Platformer2DBehavior', descriptor: Platformer2DBehavior }),
			registerSwatchSource({ kind: 'behavior', id: 'CooldownBehavior', descriptor: CooldownBehavior }));
		const low = level.entities.find(e => e.name === 'low-hopper')!, high = level.entities.find(e => e.name === 'high-hopper')!;
		const native: LevelDocument = { version: 2, solids: [], doodads: [], entities: [{ ...high, name: 'native' }] };
		const actors = await Promise.all([low, high, native.entities[0]!].map(e => createLevelActor(e))) as ReturnType<typeof createBox>[];
		expect(actors.map(a => a.getBehaviorHandle(Platformer2DBehavior)?.getOptions().jumpForce)).toEqual([5, 9, 9]);
		expect(actors[2]!.options.name).toBe('native');
		expect(actors[2]!.getBehaviorHandle(Platformer2DBehavior)?.getOptions().gravity).toBe(3);
		expect(actors.map(actor => !!actor.getBehaviorHandle(CooldownBehavior))).toEqual([false, true, true]);
		expect(colors).toEqual(['#ffdb9368', '#fff5c66f', '#fff5c66f']);
		const disabled = await createLevelActor({ ...low, catalog: { typeId: low.catalog!.typeId,
			behaviors: [{ source: 'Platformer2DBehavior', enabled: false, props: {} }] } }) as ReturnType<typeof createBox>;
		expect(disabled.getBehaviorHandle(Platformer2DBehavior)?.enabled).toBe(false);
		expect(actors[0]!.getBehaviorHandle(Platformer2DBehavior)?.enabled).toBe(true);
	});
});

it('edits a running map without rebuilding its tiles or unrelated live placements', async () => {
	const level = await fixture().document;
	const scene = new Scene();
	const actors = new Map<string, Group>();
	const spawn = vi.fn(async () => {
		const object = new Group();
		scene.add(object);
		actors.set(object.uuid, object);
		return object.uuid;
	});
	const detach = vi.fn((uuid: string) => actors.get(uuid)?.removeFromParent());
	const tileBody = vi.fn(() => ({}));
	vi.spyOn(assetManager, 'loadTexture').mockResolvedValue(new Texture());
	const session = new LevelSession({
		getScene: () => scene, cameraId: () => null, viewDirection: () => ({ x: 0, y: 0, z: -1 }),
		camera: () => null, viewport: () => null, physicsHit: () => null,
		spawnCatalog: spawn, entityObject: id => actors.get(id) ?? null,
		spawnZone: async zone => zone.name, detach, spawnHulls: () => null, spawnTerrain: () => null,
		spawnTileBody: tileBody, despawnBody() {}, publishGesture() {}, publishSelect() {}, publishNotice() {},
	});
	session.play(level);
	await session.whenReady();
	const tiles = scene.getObjectByName('level-tilemap');
	const bodies = tileBody.mock.calls.length;
	const count = spawn.mock.calls.length;
	const sync = async (hide = false) => {
		session.sync({ document: structuredClone(level), hiddenLayers: hide ? ['entity'] : [],
			selectedIds: [], activeLayer: 'entity', placement: null, tools: true });
		await session.whenReady();
	};
	await sync(true);
	expect([...actors.values()].every(object => object.layers.mask === 0)).toBe(true);
	await sync();
	expect([...actors.values()].every(object => object.layers.mask !== 0)).toBe(true);
	expect(detach).not.toHaveBeenCalled();
	expect(spawn).toHaveBeenCalledTimes(count);
	const actor = level.entities.find(entity => entity.catalog)!;
	actor.pose.position!.x += 1;
	await sync();
	expect(detach).toHaveBeenCalledTimes(1);
	expect(spawn).toHaveBeenCalledTimes(count + 1);
	expect(scene.getObjectByName('level-tilemap')).toBe(tiles);
	expect(tileBody).toHaveBeenCalledTimes(bodies);
	session.dispose();
});

it('cancels a delayed placement, cleans up a failed map, and can play again', async () => {
	const level = await fixture().document;
	const scene = new Scene(), detach = vi.fn(), despawn = vi.fn();
	let finish!: (id: string) => void;
	const host: LevelSessionHost = {
		getScene: () => scene, cameraId: () => null, viewDirection: () => ({ x: 0, y: 0, z: -1 }),
		camera: () => null, viewport: () => null, physicsHit: () => null,
		spawnCatalog: () => new Promise(resolve => { finish = resolve; }), spawnZone: async () => 'zone', detach,
		spawnHulls: () => 1, spawnTerrain: () => 2, spawnTileBody: () => 3, despawnBody: despawn,
		publishGesture() {}, publishSelect() {}, publishNotice() {},
	};
	const session = new LevelSession(host), load = vi.spyOn(assetManager, 'loadTexture').mockResolvedValue(new Texture());
	const native: LevelDocument = { version: 2, solids: [], doodads: [], entities: [] };
	session.play(level);
	const first = session.whenReady();
	await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
	// Opening the editor joins the current load while its factory is still pending.
	session.sync({ document: structuredClone(level), hiddenLayers: [], activeLayer: 'entity',
		selectedIds: [], placement: null, tools: true });
	const editing = session.whenReady();
	let superseded = false;
	void first.catch(() => { superseded = true; });
	await Promise.resolve();
	expect(superseded).toBe(false);
	session.play(native);
	await expect(first).rejects.toMatchObject({ name: 'AbortError' });
	await expect(editing).rejects.toMatchObject({ name: 'AbortError' });
	finish('stale');
	await session.whenReady();
	expect(detach).toHaveBeenCalledWith('stale');
	expect(detach).toHaveBeenCalledWith('zone');
	expect(despawn).toHaveBeenCalled();
	load.mockRejectedValueOnce(new Error('missing'));
	session.play({ ...level, entities: [] });
	await expect(session.whenReady()).rejects.toThrow(/atlas/);
	expect(scene.getObjectByName('level-preview')).toBeUndefined();
	session.play({ ...level, entities: [] });
	await session.whenReady();
	expect(scene.getObjectByName('level-tilemap')).toBeDefined();
	session.close();
	expect(scene.children).toHaveLength(0);
});
