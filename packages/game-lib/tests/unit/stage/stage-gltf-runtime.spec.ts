import { Vector2 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ZylemCamera } from '../../../src/lib/camera/zylem-camera';
import { Perspectives } from '../../../src/lib/camera/perspective';
import { assetManager } from '../../../src/lib/core/asset-manager';
import { ZylemScene } from '../../../src/lib/graphics/zylem-scene';
import { ZylemWorld } from '../../../src/lib/collision/world';
import { GameLoadingDelegate } from '../../../src/lib/game/game-loading-delegate';
import { setGridVisible } from '../../../src/lib/debug/debug-state';
import { createStage } from '../../../src/lib/stage/stage';
import { StageEntityDelegate } from '../../../src/lib/stage/stage-entity-delegate';
import { ZylemStage } from '../../../src/lib/stage/zylem-stage';

function createCamera(): ZylemCamera {
	return new ZylemCamera(Perspectives.ThirdPerson, new Vector2(800, 600));
}

function mockWorld() {
	return {
		simulation: { adapter: {} },
		update: () => {},
		destroy: () => {},
	} as any;
}

describe('ZylemStage GLTF runtime configuration', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		setGridVisible(false);
	});

	it('keeps saved marker bounds while replacing the running stage with a fresh load', async () => {
		vi.spyOn(ZylemWorld, 'create').mockResolvedValue(mockWorld());
		vi.spyOn(ZylemScene.prototype, 'setupCamera').mockResolvedValue(undefined);
		vi.spyOn(assetManager, 'configureGLTFRuntime').mockResolvedValue(undefined);
		const position = { x: 112, y: 6, z: -70 };
		const stage = createStage().playLevel({
			version: 2, solids: [], doodads: [],
			entities: [{ id: 'start', name: 'Start', typeId: 'spawn', pose: { position }, props: {} }],
		});
		setGridVisible(true);
		await stage.load('first', createCamera());
		const first = stage.wrappedStage!;
		stage.start({ me: first, globals: {} } as any);
		expect(stage.metadata.entityBounds?.min).toEqual(position);
		await stage.load('second', createCamera());
		expect(stage.metadata.entityBounds?.min).toEqual(position);
		expect(first.scene?.scene.getObjectByName('__zylem_construction_grid__')).toBeUndefined();
		stage.wrappedStage?.debugDelegate?.dispose();
	});

	it('retains wrapper identity, entity bounds and loading context across new runtime instances', async () => {
		vi.spyOn(ZylemWorld, 'create').mockResolvedValue(mockWorld());
		vi.spyOn(ZylemScene.prototype, 'setupCamera').mockResolvedValue(undefined);
		vi.spyOn(assetManager, 'configureGLTFRuntime').mockResolvedValue(undefined);
		vi.spyOn(StageEntityDelegate.prototype, 'runEntityLoadGenerator').mockResolvedValue(undefined);

		const stage = createStage({ name: 'Harbor' });
		const { uuid } = stage;
		expect(uuid).toBeTruthy();
		expect(createStage().uuid).not.toBe(uuid);
		const stageEvents = vi.fn();
		const gameEvents = vi.fn();
		const loading = new GameLoadingDelegate();
		loading.onLoading(gameEvents);
		const unsubscribe = stage.onLoading(stageEvents);
		const runtimeIds = new Set<string>();
		const bounds = { min: { x: -72, y: -8, z: 3 }, max: { x: 108, y: 16, z: 40 } };
		for (let i = 0; i < 2; i++) {
			loading.wireStageLoading(stage, 2);
			await stage.load('test-stage', createCamera(), null, 2);
			const runtime = stage.wrappedStage!;
			runtimeIds.add(runtime.uuid);
			expect(runtime.uuid).not.toBe(uuid);
			expect(runtime.state).toMatchObject({ uuid, name: 'Harbor' });
			if (i === 0) {
				runtime.state.metadata.entityBounds = bounds;
				expect(stage.metadata.entityBounds).toEqual(bounds);
			} else {
				expect(runtime.state.metadata.entityBounds).toEqual(bounds);
			}
			expect(runtime.navigation.status.stageId).toBe(runtime.uuid);
		}
		unsubscribe();
		loading.dispose();
		expect(runtimeIds.size).toBe(2);
		for (const events of [stageEvents, gameEvents]) {
			expect(events.mock.calls.map(([event]) => event.type)).toEqual(['start', 'complete', 'start', 'complete']);
			for (const [event] of events.mock.calls) {
				expect(event).toMatchObject({ stageUuid: uuid, stageName: 'Harbor', stageIndex: 2 });
			}
		}
	});

	it('configures GLTF runtime before stage entity loading in the legacy camera path', async () => {
		const legacyRenderer = { kind: 'legacy-renderer' };
		const order: string[] = [];

		vi.spyOn(ZylemWorld, 'create').mockResolvedValue(mockWorld());
		vi.spyOn(ZylemScene.prototype, 'setupCamera').mockImplementation(
			async function mockSetupCamera(_scene, camera) {
				camera.setRendererManager({ renderer: legacyRenderer } as any);
			},
		);
		const configureGLTFRuntimeSpy = vi
			.spyOn(assetManager, 'configureGLTFRuntime')
			.mockImplementation(async (options) => {
				order.push('configure');
				expect(options).toEqual({
					ktx2TranscoderPath: '/three/basis/',
					renderer: legacyRenderer,
				});
			});
		const runEntityLoadGeneratorSpy = vi
			.spyOn(StageEntityDelegate.prototype, 'runEntityLoadGenerator')
			.mockImplementation(async function mockRunEntityLoadGenerator() {
				order.push('load');
			});

		const stage = new ZylemStage([
			{
				assetLoaders: {
					gltf: {
						ktx2TranscoderPath: '/three/basis/',
					},
				},
			},
		] as any);

		await stage.load('test-stage', createCamera());

		expect(configureGLTFRuntimeSpy).toHaveBeenCalledTimes(1);
		expect(runEntityLoadGeneratorSpy).toHaveBeenCalledTimes(1);
		expect(order).toEqual(['configure', 'load']);
	});

	it('uses the shared renderer manager renderer when one is provided', async () => {
		const sharedRenderer = { kind: 'shared-renderer' };
		const rendererManager = {
			renderer: sharedRenderer,
			setPostProcessingEffects: vi.fn(),
			setupPostProcessing: vi.fn(),
			startRenderLoop: vi.fn(),
		};

		vi.spyOn(ZylemWorld, 'create').mockResolvedValue(mockWorld());
		const setupCameraSpy = vi.spyOn(
			ZylemScene.prototype,
			'setupCamera',
		);
		const setupCameraManagerSpy = vi
			.spyOn(ZylemScene.prototype, 'setupCameraManager')
			.mockResolvedValue(undefined);
		const configureGLTFRuntimeSpy = vi
			.spyOn(assetManager, 'configureGLTFRuntime')
			.mockResolvedValue(undefined);
		vi.spyOn(StageEntityDelegate.prototype, 'runEntityLoadGenerator')
			.mockResolvedValue(undefined);

		const stage = new ZylemStage([
			{
				assetLoaders: {
					gltf: {
						ktx2TranscoderPath: '/three/basis/',
					},
				},
			},
		] as any);

		await stage.load('test-stage', createCamera(), rendererManager as any);

		expect(setupCameraManagerSpy).toHaveBeenCalledTimes(1);
		expect(setupCameraSpy).not.toHaveBeenCalled();
		expect(rendererManager.setupPostProcessing).toHaveBeenCalledTimes(1);
		expect(rendererManager.startRenderLoop).toHaveBeenCalledTimes(1);
		expect(configureGLTFRuntimeSpy).toHaveBeenCalledWith({
			ktx2TranscoderPath: '/three/basis/',
			renderer: sharedRenderer,
		});
	});
});
