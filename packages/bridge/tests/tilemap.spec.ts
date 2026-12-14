import { describe, expect, it } from 'vitest';
import {
	atlasForGid,
	decodeTileCell,
	EDITOR_CAMERAS,
	encodeTileCell,
	ensureCollisionIds,
	isConvexTilePolygon,
	rotateTileFlagsCW,
	TILE_FLIP_D,
	TILE_FLIP_H,
	TILE_FLIP_V,
	tileCellToWorld,
	tileCollisionBounds,
	tilePixelToWorld,
	worldToTileCell,
	worldToTilePixel,
	type LevelTileAtlas,
	type LevelTileLayer,
	type LevelTilemap,
} from '../src/index';

const sampleMap: Pick<LevelTilemap, 'pixelsPerUnit' | 'tileWidth' | 'tileHeight'> = {
	pixelsPerUnit: 32,
	tileWidth: 32,
	tileHeight: 32,
};

const sampleLayer: Pick<LevelTileLayer, 'width' | 'height' | 'offset'> = {
	width: 10,
	height: 6,
	offset: { x: 0, y: 0 },
};

const sampleAtlas: LevelTileAtlas = {
	firstGid: 1,
	count: 40,
	columns: 8,
	image: 'tiles.png',
	imageWidth: 256,
	imageHeight: 160,
	width: 32,
	height: 32,
	margin: 0,
	spacing: 0,
	offset: { x: 0, y: 0 },
	collision: {},
};

describe('tilemap helpers', () => {
	it('encodes and decodes orthogonal flip flags as unsigned 32-bit values', () => {
		const cell = encodeTileCell(7, true, false, true);
		expect(cell).toBe(((7 | TILE_FLIP_H | TILE_FLIP_D) >>> 0));
		expect(cell).toBeGreaterThan(0);
		expect(decodeTileCell(cell)).toEqual({
			gid: 7,
			flipH: true,
			flipV: false,
			flipD: true,
		});
		expect(encodeTileCell(0, true, true, true)).toBe(0);
		expect(decodeTileCell(0)).toEqual({ gid: 0, flipH: false, flipV: false, flipD: false });
	});

	it('rotates tile flip flags 90 degrees clockwise through all 4 quarter turns', () => {
		let state = { flipH: false, flipV: false, flipD: false };
		state = rotateTileFlagsCW(state.flipH, state.flipV, state.flipD);
		expect(state).toEqual({ flipH: true, flipV: false, flipD: true });
		state = rotateTileFlagsCW(state.flipH, state.flipV, state.flipD);
		expect(state).toEqual({ flipH: true, flipV: true, flipD: false });
		state = rotateTileFlagsCW(state.flipH, state.flipV, state.flipD);
		expect(state).toEqual({ flipH: false, flipV: true, flipD: true });
		state = rotateTileFlagsCW(state.flipH, state.flipV, state.flipD);
		expect(state).toEqual({ flipH: false, flipV: false, flipD: false });
		expect(TILE_FLIP_V).toBe(0x40000000);
	});

	it('maps between world XY, tile pixels, and tile cells consistently', () => {
		const world = tilePixelToWorld(sampleMap, { x: 64, y: 96 });
		expect(world).toEqual({ x: 2, y: -3, z: 0 });
		expect(worldToTilePixel(sampleMap, world)).toEqual({ x: 64, y: 96 });

		const center = tileCellToWorld(sampleMap, sampleLayer, 3, 2);
		expect(center).toEqual({ x: 3.5, y: -2.5, width: 1, height: 1 });
		expect(worldToTileCell(sampleMap, sampleLayer, center)).toEqual({ col: 3, row: 2 });
		expect(worldToTileCell(sampleMap, sampleLayer, { x: -0.5, y: -0.5 })).toBeNull();
		expect(worldToTileCell(sampleMap, sampleLayer, { x: 10.5, y: -0.5 })).toBeNull();
	});

	it('resolves atlas ranges ignoring flip flags', () => {
		const second: LevelTileAtlas = { ...sampleAtlas, firstGid: 41, count: 10 };
		expect(atlasForGid([sampleAtlas, second], encodeTileCell(45, true, true))).toBe(second);
		expect(atlasForGid([sampleAtlas, second], encodeTileCell(5, false, true))).toBe(sampleAtlas);
		expect(atlasForGid([sampleAtlas, second], 0)).toBeUndefined();
	});

	it('validates convex tile collision polygons and computes bounds/ids', () => {
		const rect = [
			{ x: 0, y: 0 },
			{ x: 32, y: 0 },
			{ x: 32, y: 64 },
			{ x: 0, y: 64 },
		];
		const triangle = [
			{ x: 0, y: 32 },
			{ x: 32, y: 32 },
			{ x: 32, y: 0 },
		];
		const concave = [
			{ x: 0, y: 0 },
			{ x: 32, y: 0 },
			{ x: 16, y: 8 },
			{ x: 32, y: 32 },
			{ x: 0, y: 32 },
		];
		expect(isConvexTilePolygon(rect)).toBe(true);
		expect(isConvexTilePolygon(triangle)).toBe(true);
		expect(isConvexTilePolygon(concave)).toBe(false);
		expect(isConvexTilePolygon([{ x: 0, y: 0 }, { x: 1, y: 0 }])).toBe(false);

		expect(tileCollisionBounds({ points: rect })).toEqual({
			minX: 0,
			minY: 0,
			maxX: 32,
			maxY: 64,
		});

		const ids = ensureCollisionIds([
			{ points: rect },
			{ points: triangle, id: 'slope-1' },
			{ points: rect, id: 'slope-1' },
		]);
		expect(ids.map((s) => s.id)).toEqual(['tile-col-0', 'slope-1', 'tile-col-2-1']);
		expect(EDITOR_CAMERAS.front).toBe('editor:front');
	});
});
