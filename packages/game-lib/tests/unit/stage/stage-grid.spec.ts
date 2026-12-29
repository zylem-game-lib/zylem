import {
	boxBrush,
	createTerrainPlane,
	getZylemBridge,
	type LevelSyncPayload,
	type SceneOperationPayload,
	type StageMetadata,
} from '@zylem/bridge';
import { Box3, Scene, Vector2, Vector3 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { GameBridge } from '../../../src/lib/bridge/game-bridge';
import { CameraManager } from '../../../src/lib/camera/camera-manager';
import { Perspectives } from '../../../src/lib/camera/perspective';
import { ZylemCamera } from '../../../src/lib/camera/zylem-camera';
import { setGridVisible } from '../../../src/lib/debug/debug-state';
import { createBox } from '../../../src/lib/entities/primitives/box';
import { createRect } from '../../../src/lib/entities/rect';
import { ZylemStage } from '../../../src/lib/stage/zylem-stage';

const stages: ZylemStage[] = [];
const bridge = new GameBridge();

function stageWithCamera(metadata?: StageMetadata) {
	const stage = new ZylemStage([{ uuid: 'islands', metadata }]);
	stages.push(stage);
	stage.scene = { scene: new Scene(), addEntityGroup() {}, destroy() {} } as any;
	stage.world = {
		simulation: { spawn: () => null },
		collisionMap: new Map(),
		addEntity() {},
		destroyEntity() {},
		destroy() {},
	} as any;
	stage.cameraRef = new ZylemCamera(Perspectives.Fixed2D, new Vector2(800, 400), 10);
	stage.entityDelegate.attach({
		scene: stage.scene!,
		world: stage.world!,
		camera: stage.cameraRef,
		renderStrategy: null,
	});
	return stage;
}

afterEach(() => {
	bridge.disconnect();
	for (const stage of stages.splice(0)) stage.debugDelegate?.dispose();
	setGridVisible(false);
	getZylemBridge().channel.reset();
	localStorage.clear();
});

describe('Show grid', () => {
	it('changes padding with the active gameplay camera and excludes screen-pinned entities', () => {
		const stage = stageWithCamera();
		const cameras = new CameraManager();
		stage.cameraManagerRef = cameras;
		cameras.addCamera(stage.cameraRef!, 'normal');
		cameras.addCamera(new ZylemCamera(Perspectives.Fixed2D, new Vector2(600, 400), 20), 'wide');
		stage.entityDelegate.addEntityToStage(createBox({ position: [37, 4, 1] }));
		stage.entityDelegate.addEntityToStage(
			createRect({ stickToViewport: true, position: [900, 500, 0] })
		);
		setGridVisible(true);
		stage.nodeSetup({ me: stage, globals: {} } as any);
		const grid = stage.scene!.scene.getObjectByName('__zylem_construction_grid__')!;
		expect(new Box3().setFromObject(grid).max.x).toBe(57);
		cameras.setActiveCamera('wide');
		stage.debugUpdate();
		expect(new Box3().setFromObject(grid).max.x).toBe(67);
		expect(stage.state.metadata.entityBounds?.max.x).toBe(37);
	});

	it('updates saved positions when a level marker is moved while the grid is hidden', () => {
		const initial = { x: 3, y: 6, z: 9 };
		const stage = stageWithCamera({ entityBounds: { min: initial, max: initial }, entityCount: 1 });
		stage.nodeSetup({ me: stage, globals: {} } as any);
		const moved = { x: 203, y: 6, z: 9 };
		stage.debugDelegate!.syncLevel({
			document: {
				version: 2,
				solids: [],
				doodads: [],
				entities: [
					{ id: 'spawn', typeId: 'spawn', name: 'Start', props: {}, pose: { position: moved } },
				],
			},
			hiddenLayers: [],
			selectedIds: [],
			activeLayer: 'entity',
			placement: null,
		});
		expect(stage.state.metadata.entityBounds).toEqual({ min: moved, max: moved });
	});

	it('spans a level made of brushes and scaled terrain without inventing entity positions', () => {
		setGridVisible(true);
		const stage = stageWithCamera();
		stage.cameraRef = new ZylemCamera(Perspectives.TopDown, new Vector2(800, 400), 10);
		const terrain = createTerrainPlane('coast', { x: 80, y: 0, z: 15 }, 8);
		terrain.pose.scale = { x: 2, y: 1, z: 3 };
		stage.playLevel({
			version: 2,
			terrain: [terrain],
			doodads: [],
			entities: [],
			solids: [
				{ id: 'bridge', planes: boxBrush({ x: -70, y: -2, z: -35 }, { x: -30, y: 0, z: -5 }) },
			],
		});
		stage.nodeSetup({ me: stage, globals: {} } as any);
		const grid = stage.scene!.scene.getObjectByName('__zylem_construction_grid__')!;
		const box = new Box3().setFromObject(grid);
		expect(box.min.toArray()).toEqual([-90, 0, -45]);
		expect(box.max.toArray()).toEqual([108, 0, 37]);
		expect(stage.state.metadata.entityBounds).toBeNull();
	});

	it('switches the construction plane independently of the gameplay camera and tilemap', () => {
		setGridVisible(true);
		const stage = stageWithCamera();
		stage.nodeSetup({ me: stage, globals: {} } as any);
		const grid = stage.scene!.scene.getObjectByName('__zylem_construction_grid__')!;
		const size = () => new Box3().setFromObject(grid).getSize(new Vector3());
		const preview: LevelSyncPayload = {
			document: {
				version: 2,
				solids: [],
				doodads: [],
				entities: [],
				tilemap: {
					source: 'coast',
					tileWidth: 16,
					tileHeight: 16,
					pixelsPerUnit: 16,
					renderOrder: 'right-down',
					collision: [],
					atlases: [],
					layers: [],
				},
			},
			hiddenLayers: [],
			selectedIds: [],
			activeLayer: 'solid',
			placement: null,
		};
		stage.debugDelegate!.syncLevel({ ...preview, authoringDimension: '3d' });
		expect(size().y).toBeCloseTo(0);
		expect(size().z).toBeGreaterThan(0);
		stage.debugDelegate!.syncLevel({ ...preview, authoringDimension: '2d', documentChange: 'none' });
		expect(size().z).toBeCloseTo(0);
		expect(size().y).toBeGreaterThan(0);

		stage.cameraRef = new ZylemCamera(Perspectives.TopDown, new Vector2(800, 400), 10);
		stage.debugDelegate!.syncLevel({
			...preview,
			document: { version: 2, solids: [], doodads: [], entities: [] },
			authoringDimension: '2d',
		});
		expect(size().z).toBeCloseTo(0);
		expect(size().y).toBeGreaterThan(0);
	});

	it('covers offset tile layers and level markers while keeping the map edges out of saved positions', () => {
		const stage = stageWithCamera();
		stage.playLevel({
			version: 2,
			solids: [],
			doodads: [],
			entities: [
				{
					id: 'spawn',
					typeId: 'spawn',
					name: 'Spawn',
					props: {},
					pose: { position: { x: -45, y: -4, z: 3 } },
				},
			],
			tilemap: {
				source: 'coast',
				tileWidth: 16,
				tileHeight: 16,
				pixelsPerUnit: 16,
				renderOrder: 'right-down',
				collision: [],
				atlases: [],
				layers: [
					{
						name: 'land',
						offset: { x: 64, y: 32 },
						width: 90,
						height: 12,
						visible: true,
						opacity: 1,
						tint: '#ffffff',
						order: 0,
						cells: Array(1080).fill(0),
					},
				],
			},
		});
		setGridVisible(true);
		stage.nodeSetup({ me: stage, globals: {} } as any);
		const grid = stage.scene!.scene.getObjectByName('__zylem_construction_grid__')!;
		const box = new Box3().setFromObject(grid);
		expect(box.min.x).toBeCloseTo(-65);
		expect(box.max.x).toBeCloseTo(114);
		expect(box.min.y).toBeCloseTo(-24);
		expect(box.max.y).toBeCloseTo(8);
		expect(stage.state.metadata.entityBounds?.max).toEqual({ x: -45, y: -4, z: 3 });
	});

	it('shrinks on deletion, restores on undo, and follows replacement spawns while no tool is active', () => {
		setGridVisible(true);
		const stage = stageWithCamera();
		const near = createBox({ position: [4, 1, 0] });
		const far = createBox({ position: [80, 0, 0] });
		stage.entityDelegate.addEntityToStage(near);
		stage.entityDelegate.addEntityToStage(far);
		stage.nodeSetup({ me: stage, globals: {} } as any);
		const op: SceneOperationPayload = {
			kind: 'delete',
			opId: 'delete',
			label: 'Delete',
			entries: [{ uuid: far.uuid }],
		};
		const grid = stage.scene!.scene.getObjectByName('__zylem_construction_grid__')!;
		stage.debugDelegate!.applySceneOperation(op, 'redo');
		expect(new Box3().setFromObject(grid).max.x).toBe(24);
		stage.debugDelegate!.applySceneOperation(op, 'undo');
		expect(new Box3().setFromObject(grid).max.x).toBe(100);

		stage.entityDelegate.detachEntity(far.uuid);
		stage.entityDelegate.addEntityToStage(createBox({ position: [130, 7, 0] }));
		stage.debugUpdate();
		expect(stage.state.metadata.entityBounds?.max.x).toBe(130);
		expect(new Box3().setFromObject(grid).max.x).toBe(150);
	});

	it('resizes the grid and updates saved limits on a move and undo', () => {
		setGridVisible(true);
		const stage = stageWithCamera();
		const entity = createBox({});
		let position = { x: 2, y: 3, z: 0 };
		entity.body = {
			translation: () => position,
			rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
			setTranslation: (next: typeof position) => {
				position = next;
			},
			setRotation() {},
		} as any;
		stage.entityDelegate.addEntityToStage(entity);
		stage.nodeSetup({ me: stage, globals: {} } as any);
		const { channel } = getZylemBridge();
		bridge.connect({
			resolveEntity: () => entity,
			applySceneOperation: (op, direction) =>
				stage.debugDelegate!.applySceneOperation(op, direction),
		});
		const operations: SceneOperationPayload[] = [];
		const off = channel.on('scene:operation', (op) => operations.push(op));
		channel.send('entity:transform', { uuid: entity.uuid, position: { x: -105, y: 3, z: 0 } });
		off();
		const grid = stage.scene!.scene.getObjectByName('__zylem_construction_grid__')!;
		expect(new Box3().setFromObject(grid).min.x).toBeCloseTo(-125);
		expect(channel.getState('stage:metadata')).toMatchObject({
			stageId: stage.uuid,
			metadata: { entityBounds: { min: { x: -105 } } },
		});
		// A fresh preview of the unmodified source should not pick up a discarded move.
		const preview = stageWithCamera();
		preview.entityDelegate.addEntityToStage(createBox({ position: [2, 3, 0] }));
		preview.nodeSetup({ me: preview, globals: {} } as any);
		expect(preview.state.metadata.entityBounds?.min.x).toBe(2);
		channel.send('scene:operation:apply', { op: operations[0]!, direction: 'undo' });
		expect(new Box3().setFromObject(grid).min.x).toBeCloseTo(-18);
		expect(stage.state.metadata.entityBounds?.min.x).toBe(2);
	});

	it('restores saved limits on reload, keeping the new screen size out of metadata', () => {
		const bounds = { min: { x: -150, y: 6, z: 0 }, max: { x: 60, y: 9, z: 0 } };
		setGridVisible(true);
		const first = stageWithCamera({ entityBounds: bounds });
		first.nodeSetup({ me: first, globals: {} } as any);
		expect(first.state.metadata.entityBounds).toEqual(bounds);

		const next = stageWithCamera();
		next.cameraRef!.resize(1600, 400);
		next.nodeSetup({ me: next, globals: {} } as any);
		expect(next.state.metadata.entityBounds).toEqual(bounds);
		const box = new Box3().setFromObject(
			next.scene!.scene.getObjectByName('__zylem_construction_grid__')!
		);
		expect(box.min.x).toBeCloseTo(-190);
		expect(box.max.x).toBeCloseTo(100);
	});

	it('saves world positions without padding and draws an extra gameplay screen on all four sides', async () => {
		const stage = stageWithCamera();
		stage.entityDelegate.addEntityToStage(createBox({ position: [-60, 8, 2] }));
		stage.entityDelegate.addEntityToStage(createBox({ position: [120, 45, -7] }));
		stage.nodeSetup({ me: stage, globals: {} } as any);
		setGridVisible(true);
		await Promise.resolve();

		expect(stage.state.metadata?.entityBounds).toEqual({
			min: { x: -60, y: 8, z: -7 },
			max: { x: 120, y: 45, z: 2 },
		});
		const grid = stage.scene!.scene.getObjectByName('__zylem_construction_grid__')!;
		expect(grid.visible).toBe(true);
		const box = new Box3().setFromObject(grid);
		expect(box.min.x).toBeCloseTo(-80);
		expect(box.max.x).toBeCloseTo(140);
		expect(box.min.y).toBeCloseTo(-2);
		expect(box.max.y).toBeCloseTo(55);
		setGridVisible(false);
		await Promise.resolve();
		expect(grid.visible).toBe(false);
	});
});
