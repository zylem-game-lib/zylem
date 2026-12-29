/**
 * The runtime heart of a loaded stage.
 *
 * `ZylemStage` is the disposable per-load object that actually owns and drives
 * the scene, physics world, cameras, optional wasm runtime, and the suite of
 * delegates (entity, camera, loading, model, debug). It parses options into
 * config, builds scene/world during `load()`, runs the per-frame update loop
 * (physics step, behavior systems, entity updates, transform sync, camera
 * updates, render), and tears everything down on destroy. The author-facing
 * `Stage` wraps and recreates one of these on each load.
 */

import { EMPTY_LEVEL_READY, LevelReadiness } from '../level/level-readiness';
import type { StageBackground } from '../graphics/space/background-config';
import type { AmbientOcclusionOptions } from '../graphics/ambient-occlusion/config';
import { NavigationSession } from '../navigation/navigation-session';
import { getZylemBridge, type BridgeVec3, type LevelDocument, type StageMetadata } from '@zylem/bridge';
import { Color, Vector3 } from 'three';

import { ZylemWorld } from '../collision/world';
import { ZylemScene } from '../graphics/zylem-scene';
import { RenderStrategyManager } from '../graphics/render-strategy-manager';
import { resetStageVariables, setStageBackgroundColor, setStageBackgroundImage, setStageVariables, clearVariables, initialStageState, stageState } from './stage-state';

import { GameEntityInterface } from '../types/entity-types';
import { debugState, isEditorInteractionActive } from '../debug/debug-state';

import { SetupContext, UpdateContext, DestroyContext } from '../core/base-node-life-cycle';
import { LifeCycleBase } from '../core/lifecycle-base';
import { syncRenderPoses, type StageSystem } from '../systems/transformable.system';
import { BaseNode } from '../core/base-node';
import { nanoid } from 'nanoid';
import { Stage } from './stage';
import { CameraWrapper } from '../camera/camera';
import { CameraManager } from '../camera/camera-manager';
import { RendererManager, type ZylemPostEffect } from '../camera/renderer-manager';
import { StageDebugDelegate } from './stage-debug-delegate';
import {
	finishStageFrame,
	beginStageFrameSection,
	endStageFrameSection,
} from './stage-frame-profiler';
import { StageCameraDelegate } from './stage-camera-delegate';
import { StageLoadingDelegate } from './stage-loading-delegate';
import { cancelStageFrames, stageFrameRendered } from '../game/stage-frame';
import { StageEntityModelDelegate } from './stage-entity-model-delegate';
import { BaseEntityInterface } from '../types/entity-types';
import { ZylemCamera } from '../camera/zylem-camera';
import { LoadingEvent } from '../core/interfaces';
import { assetManager } from '../core/asset-manager';
import {
	parseStageOptions,
	resolveGLTFLoaderConfig,
	type StageAssetLoaderConfig,
} from './stage-config';
import type { Vec3Components } from '../core/vector';
import type { BehaviorSystem, BehaviorSystemFactory } from '@zylem/behaviors/core';
import { applyTransformChanges, TransformableEntity } from '../actions/capabilities/apply-transform';
import { StageEntityDelegate, StageEntityInput } from './stage-entity-delegate';
import { StagePointerDelegate, type StagePointerHost } from './stage-pointer-delegate';
import type { GameInputConfig } from '../game/game-interfaces';
export type { LoadingEvent };

export interface ZylemStageConfig {
	/** Wrapper identity, stable for every load of this stage. */
	uuid?: string;
	/** Display name. Multiple stages may share a name. */
	name?: string;
	metadata?: StageMetadata;
	/** Input overrides merged over the game's defaults while this stage is active. */
	input?: GameInputConfig;
	background?: StageBackground;
	inputs: Record<string, string[]>;
	backgroundColor: Color | string;
	backgroundImage: string | null;
	backgroundShader: any | null;
	gravity: Vector3 | Vec3Components;
	variables: Record<string, any>;
	/** Physics update rate in Hz (default 60). */
	physicsRate: number;
	/** Optional runtime loader configuration for stage-managed assets. */
	assetLoaders?: StageAssetLoaderConfig;
	/**
	 * When `false`, suppress the engine's built-in ambient + directional
	 * lights so the stage owns its lighting rig entirely (usually via
	 * `createLight(...)` entities). Defaults to `true`.
	 */
	defaultLighting: boolean;
	/**
	 * Postprocessing effects applied in order between the scene pass and the
	 * display output (e.g. effects from `@zylem/shaders`). Only active for
	 * single fullscreen-camera rendering.
	 */
	postProcessingEffects?: ZylemPostEffect[];
	/** Screen-space ambient occlusion, disabled by default. */
	ambientOcclusion?: AmbientOcclusionOptions;
	stageRef?: Stage;
}

/**
 * `BehaviorSystem.postUpdate` is optional and newer than the pinned
 * `@zylem/behaviors` typings, so the stage calls it through this shape to stay
 * compatible with either release.
 */
type PostPhysicsBehaviorSystem = {
	postUpdate?: (ecs: unknown, delta: number) => void;
};

export type StageOptionItem = Partial<ZylemStageConfig> | CameraWrapper | StageEntityInput;
export type StageOptions = StageOptionItem[];

export type StageState = ZylemStageConfig & { metadata: StageMetadata; entities: GameEntityInterface[] };

const STAGE_TYPE = 'Stage';

/**
 * ZylemStage orchestrates scene, physics world, entities, and lifecycle.
 *
 * Responsibilities:
 * - Manage stage configuration (background, inputs, gravity, variables)
 * - Initialize and own `ZylemScene` and `ZylemWorld`
 * - Coordinate delegates for entities, camera, loading, debug, and models
 * - Drive per-frame updates and transform system
 */
export class ZylemStage extends LifeCycleBase<ZylemStage> {
	public type = STAGE_TYPE;
	readonly navigation: NavigationSession;

	state: StageState = { ...initialStageState, metadata: {} };
	gravity: Vector3 | Vec3Components;

	world: ZylemWorld | null;
	scene: ZylemScene | null;
	renderStrategy: RenderStrategyManager | null = null;

	debugDelegate: StageDebugDelegate | null = null;
	/** A level passed to {@link playLevel} before `_setup` created the delegate that plays it. */
	private pendingLevel: LevelDocument | null = null;
	declare private pendingLevelReady?: LevelReadiness;
	/** Play-mode hover, drop, and click-to-place. Suspended while the editor tools are live. */
	readonly pointerDelegate: StagePointerDelegate;

	/** Per-load id for navigation and lifecycle events. The wrapper owns the stable UUID. */
	uuid: string;
	wrapperRef: Stage | null = null;
	camera?: CameraWrapper;
	cameras: CameraWrapper[] = [];
	cameraRef?: ZylemCamera | null = null;
	/** Camera manager for multi-camera support */
	cameraManagerRef: CameraManager | null = null;
	/** Shared renderer manager (injected by the game) */
	rendererManager: RendererManager | null = null;

	// Delegates
	private cameraDelegate: StageCameraDelegate;
	private loadingDelegate: StageLoadingDelegate;
	private entityModelDelegate: StageEntityModelDelegate;
	private readonly childUpdateParams = {} as UpdateContext<any>;
	private readonly sceneUpdateParams = { delta: 0 };
	private readonly syncRenderContext: { _childrenMap: Map<string, any> | null; _world: ZylemWorld | null } = {
		_childrenMap: null,
		_world: null,
	};

	/** Entity management delegate — public for external consumers (debug, transform system). */
	readonly entityDelegate: StageEntityDelegate;

	/**
	 * Create a new stage.
	 * @param options Stage options: partial config, camera, and initial entities or factories
	 */
	constructor(options: StageOptions = [], stageIndex = 0) {
		super();
		this.world = null;
		this.scene = null;
		this.uuid = nanoid();
		const stage = this;
		this.navigation = new NavigationSession({
			get stageId() { return stage.uuid; },
			scene: () => this.scene?.scene ?? null,
			status: status => getZylemBridge().channel.send('navigation:status', status),
			baked: (requestId, asset) => getZylemBridge().channel.send('navigation:baked', { stageId: this.uuid, requestId, asset }),
			path: (result, requestId) => getZylemBridge().channel.send('navigation:path', { stageId: this.uuid, requestId, result }),
			edit: edit => getZylemBridge().channel.send('navigation:edit', { stageId: this.uuid, edit }),
		});

		// Initialize delegates
		this.cameraDelegate = new StageCameraDelegate(this);
		this.loadingDelegate = new StageLoadingDelegate();
		this.entityModelDelegate = new StageEntityModelDelegate();
		this.entityDelegate = new StageEntityDelegate(this.loadingDelegate, this.entityModelDelegate);
		this.pointerDelegate = new StagePointerDelegate(stagePointerHost(this));

		// Parse the options array using the stage-config module
		const parsed = parseStageOptions(options);
		this.camera = parsed.camera;
		this.cameras = parsed.cameras;
		this.entityDelegate.children = parsed.entities;

		// Async entities are queued via enqueue which handles deferred loading
		if (parsed.asyncEntities.length) {
			this.entityDelegate.enqueue(...parsed.asyncEntities);
		}

		// Update state with resolved config
		this.state = {
			...this.state,
			uuid: parsed.config.uuid,
			name: parsed.config.name ?? `Stage ${stageIndex + 1}`,
			metadata: parsed.config.metadata,
			input: parsed.config.input,
			inputs: parsed.config.inputs,
			backgroundColor: parsed.config.backgroundColor,
			background: parsed.config.background,
			backgroundImage: parsed.config.backgroundImage,
			backgroundShader: parsed.config.backgroundShader,
			gravity: parsed.config.gravity,
			variables: parsed.config.variables,
			physicsRate: parsed.config.physicsRate,
			assetLoaders: parsed.config.assetLoaders,
			defaultLighting: parsed.config.defaultLighting,
			postProcessingEffects: parsed.config.postProcessingEffects,
			ambientOcclusion: parsed.config.ambientOcclusion,
			entities: [],
		};

		this.loadingDelegate.setStageContext(this.state.name!, stageIndex, this.state.uuid);
		this.gravity = parsed.config.gravity ?? new Vector3(0, 0, 0);
	}

	private setState() {
		const { backgroundColor, backgroundImage } = this.state;
		stageState.uuid = this.state.uuid;
		stageState.name = this.state.name;
		const color = backgroundColor instanceof Color ? backgroundColor : new Color(backgroundColor);
		setStageBackgroundColor(color);
		setStageBackgroundImage(backgroundImage);
		setStageVariables(this.state.variables ?? {});
	}

	/**
	 * Resolve the active renderer, preferring the shared renderer manager and
	 * falling back to the camera's own renderer.
	 */
	private resolveRenderer(zylemCamera: ZylemCamera) {
		if (this.rendererManager?.renderer) {
			return this.rendererManager.renderer;
		}
		if (zylemCamera.renderer) {
			return zylemCamera.renderer;
		}
		return null;
	}

	/**
	 * Load and initialize the stage's scene and world.
	 * Uses generator pattern to yield control to event loop for real-time progress.
	 * @param id DOM element id for the renderer container
	 * @param camera Optional camera override
	 */
	async load(id: string, camera?: ZylemCamera | null, rendererManager?: RendererManager | null) {
		this.setState();

		if (rendererManager) {
			this.rendererManager = rendererManager;
		}

		// Build camera manager first so we can use its primary camera as the
		// canonical camera reference.
		if (this.rendererManager) {
			this.cameraManagerRef = this.cameraDelegate.buildCameraManager(
				camera,
				...this.cameras
			);
		}

		// Derive the resolved camera from the camera manager's primary camera
		// (when available), otherwise fall back to the legacy single-camera path.
		const zylemCamera = this.cameraManagerRef?.primaryCamera
			?? this.cameraDelegate.resolveCamera(camera, this.camera);
		this.cameraRef = zylemCamera;
		this.scene = new ZylemScene(id, zylemCamera, this.state);

		const gravity = this.gravity ?? new Vector3(0, 0, 0);
		this.world = await ZylemWorld.create(gravity, this.state.physicsRate);

		this.scene.setup();

		// Setup cameras: prefer camera manager, fall back to legacy single camera
		if (this.cameraManagerRef && this.rendererManager) {
			await this.scene.setupCameraManager(this.scene.scene, this.cameraManagerRef, this.rendererManager);
			const primaryCam = this.cameraManagerRef.primaryCamera;
			await this.scene.setupBackground(this.rendererManager.renderer, (primaryCam ?? zylemCamera).camera);
			if (primaryCam) {
				this.rendererManager.setPostProcessingEffects(this.state.postProcessingEffects ?? []);
				this.rendererManager.setupPostProcessing(this.scene.scene, primaryCam.camera, this.state.ambientOcclusion ?? false);
			}
			// Pipeline/follow-camera runs inside `_update` (after transformSystem).
			// The renderer loop calls `CameraManager.render` (orbit pre-tick +
			// draw) display-frame-synced so damping works while paused.
			this.rendererManager.startRenderLoop(() => {
				if (this.cameraManagerRef?.render(this.scene!.scene)) stageFrameRendered(this);
			});
		} else {
			await this.scene.setupCamera(this.scene.scene, zylemCamera);
			await this.scene.setupBackground(this.resolveRenderer(zylemCamera), zylemCamera.camera);
		}

		const renderer = this.resolveRenderer(zylemCamera);
		await assetManager.configureGLTFRuntime({
			renderer,
			...resolveGLTFLoaderConfig(this.state.assetLoaders?.gltf),
		});

		this.entityModelDelegate.attach(
			this.scene,
			(entity) => this.entityDelegate.handleLateModelReady(entity),
			(entityId) => this.entityDelegate.handleLoadSettled(entityId),
		);

		// Initialize managed render paths (bundles + instancing)
		this.renderStrategy = new RenderStrategyManager();
		this.renderStrategy.setScene(this.scene.scene);

		// Attach entity delegate context now that scene/world are ready
		this.entityDelegate.attach({
			scene: this.scene,
			world: this.world,
			renderStrategy: this.renderStrategy,
			camera: zylemCamera,
		});

		this.loadingDelegate.emitStart();
		await this.entityDelegate.runEntityLoadGenerator();

		this.entityDelegate.isLoaded = true;
		if (this.pendingLevel) {
			this.mountPendingLevel();
			// A replacement requested during loading becomes the level seen by setup.
			let observed: Promise<void>;
			do {
				observed = this.whenLevelReady();
				try { await observed; }
				catch (error) {
					if (!(error instanceof DOMException && error.name === 'AbortError')) throw error;
				}
			} while (this.debugDelegate && observed !== this.debugDelegate.whenLevelReady());
		}
		this.loadingDelegate.emitComplete();
	}

	/**
	 * Idempotency guard for `_setup`. The initial stage is currently set up
	 * twice — once when `ZylemGame.loadStage` runs for non-initial stages
	 * (so every stage gets a `StageDebugDelegate`, stage.onSetup callbacks,
	 * etc.), and once from `ZylemGame.start()` for the very first stage.
	 * Keeping a flag here lets both call sites invoke `stage.start(...)`
	 * safely; the second call is a no-op.
	 */
	public hasSetup: boolean = false;

	protected _setup(params: SetupContext<ZylemStage>): void {
		if (this.hasSetup) {
			return;
		}
		if (!this.scene || !this.world) {
			this.logMissingEntities();
			return;
		}
		// Debug delegate is self-managing — it subscribes to debugState internally
		// and activates/deactivates visuals and camera debug automatically.
		this.hasSetup = true;
		this.mountPendingLevel();
	}

	private mountPendingLevel(): void {
		this.debugDelegate ??= new StageDebugDelegate(this);
		const level = this.pendingLevel;
		this.pendingLevel = null;
		if (level) this.debugDelegate.playLevel(level);
		else this.debugDelegate.syncGrid();
		this.pendingLevelReady?.resolve(this.debugDelegate.whenLevelReady());
		this.pendingLevelReady = undefined;
	}

	whenLevelReady(): Promise<void> {
		if (this.pendingLevelReady) return this.pendingLevelReady.promise;
		if (this.debugDelegate) return this.debugDelegate.whenLevelReady();
		if (!this.pendingLevel) return EMPTY_LEVEL_READY;
		return (this.pendingLevelReady = new LevelReadiness()).promise;
	}

	/**
	 * Install or replace the level's geometry, collision, zones, and catalog actors.
	 * A request made before load is mounted once the scene and world exist.
	 */
	playLevel(document: LevelDocument): void {
		this.pendingLevelReady?.cancel();
		this.pendingLevelReady = undefined;
		if (!this.debugDelegate) {
			this.pendingLevel = document;
			return;
		}
		this.debugDelegate.playLevel(document);
	}

	/** The closest sculpted terrain below this world position, or null outside the terrain. */
	terrainAt(position: BridgeVec3) {
		return this.debugDelegate?.terrainAt(position) ?? null;
	}

	/** Remove the played level, its collision, and its navigation data. Stage entities stay. */
	closeLevel(loadError?: unknown): void {
		if (loadError !== undefined) {
			(this.pendingLevelReady ??= new LevelReadiness()).reject(loadError);
		} else {
			this.pendingLevelReady?.cancel();
			this.pendingLevelReady = undefined;
		}
		this.pendingLevel = null;
		this.debugDelegate?.closeLevel();
	}

	protected _update(params: UpdateContext<ZylemStage>): void {
		const { delta } = params;
		if (!this.scene || !this.world) {
			this.logMissingEntities();
			return;
		}

		const world = this.world;
		const scene = this.scene;

		// Behavior systems run first: they write this frame's inputs into the
		// wasm runtime (and read last step's snapshots for their handles).
		// (First `update` arg is unused / reserved.)
		beginStageFrameSection('behaviorSystems');
		const behaviorSystems = this.entityDelegate.behaviorSystems;
		for (let i = 0; i < behaviorSystems.length; i++) {
			behaviorSystems[i]!.update(undefined, delta);
		}
		endStageFrameSection();

		beginStageFrameSection('entityLoop');
		const childParams = this.childUpdateParams;
		childParams.delta = params.delta;
		childParams.inputs = params.inputs;
		childParams.globals = params.globals;
		childParams.camera = params.camera;
		childParams.stage = params.stage;
		childParams.game = params.game;
		for (const child of this.entityDelegate.childrenMap.values()) {
			childParams.me = child;
			child.nodeUpdate(childParams);

			// Apply pending transformations after update callbacks
			const transformable = child as unknown as TransformableEntity;
			if (transformable.transformStore) {
				applyTransformChanges(transformable, transformable.transformStore);
			}

			if (child.markedForRemoval) {
				this.entityDelegate.removeEntityByUuid(child.uuid);
			}
		}
		endStageFrameSection();

		// Step the wasm simulation (fixed timestep + collision dispatch) after
		// behaviors and entities have written their inputs/intents.
		beginStageFrameSection('worldUpdate');
		world.update(params);
		endStageFrameSection();

		// Behavior systems that need this frame's post-step state (e.g. wasm-side
		// teleports) run here, before render poses are read.
		beginStageFrameSection('behaviorPostUpdate');
		for (let i = 0; i < behaviorSystems.length; i++) {
			(behaviorSystems[i] as PostPhysicsBehaviorSystem).postUpdate?.(undefined, delta);
		}
		endStageFrameSection();

		// Sync physics to rendering AFTER the simulation stepped
		beginStageFrameSection('syncRenderPoses');
		this.syncRenderContext._childrenMap = this.entityDelegate.childrenMap;
		this.syncRenderContext._world = world;
		syncRenderPoses(this.syncRenderContext as unknown as StageSystem);
		endStageFrameSection();

		// Sync managed render paths from the slot-indexed render buffer (pack instancing only).
		beginStageFrameSection('renderStrategy');
		this.renderStrategy?.update(world.interpolationAlpha);
		endStageFrameSection();

		// Update cameras here — strictly AFTER transformSystem writes
		// `group.position` — so follow-cameras read this frame's synced pose,
		// not the previous frame's. The renderer loop is render-only.
		beginStageFrameSection('camera');
		if (this.cameraManagerRef) {
			this.cameraManagerRef.update(delta);
		} else {
			this.cameraRef?.update(delta);
		}
		endStageFrameSection();

		beginStageFrameSection('scene');
		scene.updateBackground(this.cameraManagerRef?.primaryCamera?.camera ?? this.cameraRef!.camera, delta);
		this.sceneUpdateParams.delta = delta;
		scene.update(this.sceneUpdateParams);
		endStageFrameSection();

		// After the camera moves, so a strategy pan doesn't leave the preview
		// a frame behind. The delegate no-ops while the editor owns the pointer.
		this.pointerDelegate.update(delta);

		finishStageFrame();
	}

	public outOfLoop() {
		this.debugUpdate();
	}

	/** Update debug overlays and the editor's pointer tools. */
	public debugUpdate() {
		// An armed tool ticks here too, not just debug mode: the delegate decides
		// which of its layers apply. Gating the whole delegate on `enabled` meant
		// the Add tool drew no preview and swallowed clicks with debug switched off.
		if (!isEditorInteractionActive()) {
			// Resizes and late spawns also affect a grid shown without any tool armed.
			if (debugState.gridVisible) this.debugDelegate?.syncGrid();
			return;
		}
		beginStageFrameSection('debugUpdate');
		this.debugDelegate?.update();
		endStageFrameSection();
	}

	/** Cleanup owned resources when the stage is destroyed. */
	protected _destroy(params: DestroyContext<ZylemStage>): void {
		cancelStageFrames(this);
		// Drop the cursor preview and its listeners before entities go away, so
		// a hover callback doesn't run against a stage that's already tearing down.
		this.pointerDelegate.dispose();
		this.pendingLevelReady?.cancel();
		this.pendingLevelReady = undefined;
		this.pendingLevel = null;
		this.debugDelegate?.dispose();
		this.debugDelegate = null;
		this.navigation.dispose();

		// Delegate handles entity + behavior system cleanup
		this.entityDelegate.destroyAll();

		this.world?.destroy();
		this.scene?.destroy();

		this.entityModelDelegate.dispose();

		// Dispose managed render paths
		this.renderStrategy?.dispose();
		this.renderStrategy = null;

		// Stop renderer render loop if using renderer manager
		if (this.rendererManager) {
			this.rendererManager.stopRenderLoop();
		}

		this.world = null as any;
		this.scene = null as any;
		this.cameraRef = null;
		this.cameraManagerRef = null;

		stageState.uuid = undefined;
		stageState.name = undefined;
		// Clear reactive stage variables on unload.
		resetStageVariables();
		clearVariables(this);
	}

	// ─── Forwarding API ──────────────────────────────────────────────────────

	/** Forward to entity delegate. */
	async spawnEntity(child: BaseNode) {
		return this.entityDelegate.spawnEntity(child);
	}

	/** Forward to entity delegate. */
	buildEntityState(child: BaseNode): Partial<BaseEntityInterface> {
		return this.entityDelegate.buildEntityState(child);
	}

	/** Forward to entity delegate. */
	onEntityAdded(callback: (entity: BaseNode) => void, options?: { replayExisting?: boolean }) {
		return this.entityDelegate.onEntityAdded(callback, options);
	}

	onLoading(callback: (event: LoadingEvent) => void) {
		return this.loadingDelegate.onLoading(callback);
	}

	/**
	 * Register an ECS behavior system to run each frame.
	 * @param systemOrFactory A BehaviorSystem instance or factory function
	 * @returns this for chaining
	 */
	registerSystem(systemOrFactory: BehaviorSystem | BehaviorSystemFactory): this {
		this.entityDelegate.registerSystem(systemOrFactory);
		return this;
	}

	/** Forward to entity delegate. */
	removeEntityByUuid(uuid: string): boolean {
		return this.entityDelegate.removeEntityByUuid(uuid);
	}

	/** Forward to entity delegate. */
	getEntityByName(name: string) {
		return this.entityDelegate.getEntityByName(name);
	}

	/** Forward to entity delegate. */
	enqueue(...items: StageEntityInput[]) {
		this.entityDelegate.enqueue(...items);
	}

	logMissingEntities() {
		console.warn('Zylem world or scene is null');
	}

	// ─── Camera management forwarding ─────────────────────────────────────

	/** Add a camera to this stage's camera manager. */
	addCamera(camera: ZylemCamera, name?: string): string | null {
		if (!this.cameraManagerRef) {
			console.warn('ZylemStage: CameraManager not available. Ensure stage is loaded with a RendererManager.');
			return null;
		}
		return this.cameraManagerRef.addCamera(camera, name);
	}

	/** Remove a camera from this stage's camera manager. */
	removeCamera(nameOrRef: string | ZylemCamera): boolean {
		return this.cameraManagerRef?.removeCamera(nameOrRef) ?? false;
	}

	/** Set the active camera by name or reference. */
	setActiveCamera(nameOrRef: string | ZylemCamera): boolean {
		return this.cameraManagerRef?.setActiveCamera(nameOrRef) ?? false;
	}

	/** Get a camera by name from the camera manager. */
	getCamera(name: string): ZylemCamera | null {
		return this.cameraManagerRef?.getCamera(name) ?? null;
	}

	/** Resize renderer viewport. */
	resize(width: number, height: number) {
		if (this.scene) {
			this.scene.updateRenderer(width, height);
		}
	}
}

function stagePointerHost(stage: ZylemStage): StagePointerHost {
	return {
		getScene: () => stage.scene?.scene ?? null,
		raycast: (origin, direction, maxDistance) => {
			const hit = stage.world?.raycast(origin, direction, maxDistance);
			if (!hit) return null;
			return { distance: hit.distance, normal: hit.normal };
		},
		addSpawn: (entity) => {
			if (stage.wrapperRef) {
				stage.wrapperRef.add(entity as StageEntityInput);
				return;
			}
			stage.enqueue(entity as StageEntityInput);
		},
		getCanvas: () => stage.rendererManager?.getDomElement() ?? null,
		getCamera: () =>
			(stage.cameraManagerRef?.primaryCamera ?? stage.cameraRef)?.camera ?? null,
		onSessionEnded: () => {
			stage.wrapperRef?.abandonPlacement();
		},
	};
}
