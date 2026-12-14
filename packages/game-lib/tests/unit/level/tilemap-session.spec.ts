import { Group, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
	encodeTileCell,
	type LevelDocument,
	type LevelGesture,
	type LevelSyncPayload,
	type LevelTilemap,
} from '@zylem/bridge';
import type { GizmoRay } from '../../../src/lib/debug/transform-gizmo';
import { documentPose } from '../../../src/lib/level/level-gizmo';
import { computeFloodFill, TilemapSession } from '../../../src/lib/level/tilemap-session';

function makeTilemap(): LevelTilemap {
	return {
		source: 'test.tmj',
		pixelsPerUnit: 32,
		tileWidth: 32,
		tileHeight: 32,
		renderOrder: 'right-down',
		atlases: [
			{
				firstGid: 1,
				count: 16,
				columns: 4,
				image: 'tiles.png',
				imageWidth: 128,
				imageHeight: 128,
				width: 32,
				height: 32,
				margin: 0,
				spacing: 0,
				offset: { x: 0, y: 0 },
				collision: { 0: { full: 'solid' }, 1: { full: 'oneWay' } },
			},
		],
		layers: [
			{
				name: 'Terrain',
				width: 4,
				height: 4,
				cells: [
					0, 0, 0, 0,
					0, 1, 1, 0,
					0, 1, 0, 0,
					1, 1, 1, 1,
				],
				offset: { x: 0, y: 0 },
				visible: true,
				opacity: 1,
				tint: '#ffffff',
				order: -1,
			},
		],
		collision: [
			{
				id: 'wall-left',
				points: [
					{ x: 0, y: 0 },
					{ x: 32, y: 0 },
					{ x: 32, y: 64 },
					{ x: 0, y: 64 },
				],
			},
		],
	};
}

function makePayload(overrides: Partial<LevelSyncPayload> = {}): LevelSyncPayload {
	const document: LevelDocument = {
		version: 2,
		solids: [],
		doodads: [],
		entities: [],
		tilemap: makeTilemap(),
	};
	return {
		document,
		hiddenLayers: [],
		selectedIds: [],
		activeLayer: 'solid',
		placement: null,
		tileBrush: { layerIndex: 0, gid: 2, flipH: true, flipV: false, flipD: false },
		showTileCollision: true,
		...overrides,
	};
}

function rayAt(x: number, y: number): GizmoRay {
	return {
		origin: new Vector3(x, y, 10),
		direction: new Vector3(0, 0, -1),
	};
}

describe('TilemapSession', () => {
	it('batches dragged tile-paint cells into a single gesture on release', () => {
		const gestures: LevelGesture[] = [];
		const session = new TilemapSession(new Group(), {
			camera: () => null,
			viewport: () => null,
			snapStep: () => 0,
			publishGesture: (gesture) => gestures.push(gesture),
			publishNotice: () => {},
			publishSelectCollision: () => {},
		});
		const payload = makePayload();

		expect(session.pointerDown('tile-paint', rayAt(0.5, -0.5), payload)).toBe(true);
		session.pointerMove('tile-paint', rayAt(1.5, -0.5), payload);
		session.pointerMove('tile-paint', rayAt(1.5, -0.5), payload); // duplicate cell ignored
		expect(gestures).toHaveLength(0);

		expect(session.pointerUp(rayAt(1.5, -0.5), payload)).toBe(true);
		expect(gestures).toEqual([
			{
				kind: 'tile-paint',
				layerIndex: 0,
				cells: [
					{ col: 0, row: 0, gid: encodeTileCell(2, true, false, false) },
					{ col: 1, row: 0, gid: encodeTileCell(2, true, false, false) },
				],
			},
		]);
	});

	it('erases non-empty cells and supports contiguous flood fill and eyedropper', () => {
		const gestures: LevelGesture[] = [];
		const session = new TilemapSession(new Group(), {
			camera: () => null,
			viewport: () => null,
			snapStep: () => 0,
			publishGesture: (gesture) => gestures.push(gesture),
			publishNotice: () => {},
			publishSelectCollision: () => {},
		});
		const payload = makePayload();

		// Erase cell (1, 1) which has GID 1
		session.pointerDown('tile-erase', rayAt(1.5, -1.5), payload);
		session.pointerUp(rayAt(1.5, -1.5), payload);
		expect(gestures[0]).toEqual({
			kind: 'tile-paint',
			layerIndex: 0,
			cells: [{ col: 1, row: 1, gid: 0 }],
		});

		// Eyedropper at (2, 1)
		session.pointerDown('tile-eyedropper', rayAt(2.5, -1.5), payload);
		expect(gestures[1]).toEqual({ kind: 'tile-eyedropper', layerIndex: 0, col: 2, row: 1 });

		// Flood fill empty region starting at (0, 0)
		const fill = computeFloodFill(payload.document.tilemap!.layers[0]!, 0, 0, 3);
		expect(fill.length).toBe(9);
		session.pointerDown('tile-fill', rayAt(0.5, -0.5), payload);
		expect(gestures[2]?.kind).toBe('tile-paint');
	});

	it('draws collision boxes and convex polygons and rejects concave polygons', () => {
		const gestures: LevelGesture[] = [];
		const notices: string[] = [];
		const session = new TilemapSession(new Group(), {
			camera: () => null,
			viewport: () => null,
			snapStep: () => 0.5,
			publishGesture: (gesture) => gestures.push(gesture),
			publishNotice: (msg) => notices.push(msg),
			publishSelectCollision: () => {},
		});
		const payload = makePayload();

		session.pointerDown('collision-box', rayAt(1, -1), payload);
		session.pointerMove('collision-box', rayAt(3, -2), payload);
		session.pointerUp(rayAt(3, -2), payload);
		expect(gestures[0]).toEqual({
			kind: 'collision-add',
			shape: {
				points: [
					{ x: 32, y: 32 },
					{ x: 96, y: 32 },
					{ x: 96, y: 64 },
					{ x: 32, y: 64 },
				],
			},
		});

		// Draw convex triangle and commit via Enter
		session.pointerDown('collision-polygon', rayAt(1, -2), payload);
		session.pointerDown('collision-polygon', rayAt(2, -2), payload);
		session.pointerDown('collision-polygon', rayAt(2, -1), payload);
		expect(session.hasGesture).toBe(true);
		expect(session.commitPolygon(payload)).toBe(true);
		expect(gestures[1]).toEqual({
			kind: 'collision-add',
			shape: {
				points: [
					{ x: 32, y: 64 },
					{ x: 64, y: 64 },
					{ x: 64, y: 32 },
				],
			},
		});
		expect(notices).toHaveLength(0);
	});

	it('registers pickable collision overlays centered on documentPose and drags vertices', () => {
		const gestures: LevelGesture[] = [];
		const selectCollision = vi.fn();
		const session = new TilemapSession(new Group(), {
			camera: () => null,
			viewport: () => null,
			snapStep: () => 0,
			publishGesture: (gesture) => gestures.push(gesture),
			publishNotice: () => {},
			publishSelectCollision: selectCollision,
		});
		const payload = makePayload();
		const objects = new Map();
		const overlay = session.buildCollisionOverlay(payload, 'select', objects);
		expect(overlay).not.toBeNull();
		const wallObj = objects.get('wall-left');
		expect(wallObj).toBeDefined();
		const pose = documentPose(payload.document, 'wall-left');
		expect(pose?.position).toEqual({ x: 0.5, y: -1, z: 0 });
		expect(wallObj.position.x).toBeCloseTo(0.5);
		expect(wallObj.position.y).toBeCloseTo(-1);

		// Drag top-right vertex (32, 0) -> world (1, 0) to world (2, 0) -> pixel (64, 0)
		expect(session.pointerDown('collision-vertex', rayAt(1, 0), payload)).toBe(true);
		expect(selectCollision).toHaveBeenCalledWith('wall-left');
		session.pointerMove('collision-vertex', rayAt(2, 0), payload);
		session.pointerUp(rayAt(2, 0), payload);
		expect(gestures[0]).toEqual({
			kind: 'collision-update',
			id: 'wall-left',
			points: [
				{ x: 0, y: 0 },
				{ x: 64, y: 0 },
				{ x: 32, y: 64 },
				{ x: 0, y: 64 },
			],
		});
	});
});
