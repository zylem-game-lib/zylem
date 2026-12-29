import { state, setGlobal, getGlobals, initGlobals, resetGlobals } from './game-state';

import { debugState, isPaused, setDebugFlag } from '../debug/debug-state';
import { entityThumbnailCache } from '../debug/entity-thumbnail';

import { Game } from './game';
import type { StageLoadedEvent } from '../core/interfaces';
import { UpdateContext, SetupContext, DestroyContext } from '../core/base-node-life-cycle';
import { InputManager } from '../input/input-manager';
import { SpriteCursor } from '../input/sprite-cursor';
import { mergeInputConfigs } from '../input/input-presets';
import { Timer } from '../core/three-addons/Timer';
import { ZylemCamera } from '~/lib/camera/zylem-camera';
import { RendererManager } from '../camera/renderer-manager';
import { Stage } from '../stage/stage';
import type { StageConfigLike } from '../stage/stage-config';
import { BaseGlobals, GameInputConfig, ZylemGameConfig } from './game-interfaces';
import {
	GameConfig,
	resolveGameConfig,
	resolveMobileControlsInput,
	type ResolveGameConfigRuntime,
} from './game-config';
import { AspectRatioDelegate } from '../device/aspect-ratio';
import { GameCanvas } from './game-canvas';
import { StageCover } from '../graphics/stage-cover';
import { GameDebugDelegate } from './game-debug-delegate';
import { GameLoadingDelegate, GameLoadingEvent } from './game-loading-delegate';
import { gameEventBus, GameStateUpdatedPayload } from './game-event-bus';
import { zylemEventBus } from '../events';
import {
	GameBridge,
	entityTypeName,
	publishSceneOperation,
	readEntityPose,
	readEntityScale,
	readLiveEntityPose,
} from '../bridge/game-bridge';
import { normalizeVec3, VEC3_ZERO, type Vec3Input } from '../core/vector';
import type { GameEntity } from '../entities/entity';
import { actorPlacements } from '../level/actor-identity';
import { isHudEntity } from '../entities/screen-anchor';
import {
	buildCatalogDescriptors,
	getEntityType,
	onEntityRegistryChanged,
} from '../entities/entity-registry';
import { getZylemBridge, type BridgePose } from '@zylem/bridge';
import { nanoid } from 'nanoid';
import type {
	BridgeNdc,
	EntitySummaryPayload,
	GameConfigPayload,
	StageConfigPayload,
} from '@zylem/bridge';
import { GameRendererObserver } from './game-renderer-observer';
import { ZylemStage } from '../core';
import {
	resolveStageTransition,
	type StageTransitionConfig,
} from '../graphics/stage-transition';
import { usesManagedRenderPath } from '../graphics/render-category';
import { CutscenePreviewController } from '../cinematics/preview-controller';

export type { GameLoadingEvent };

type ZylemGameOptions<TGlobals extends BaseGlobals> = ZylemGameConfig<Stage, ZylemGame<TGlobals>, TGlobals> & Partial<GameConfig>

// TODO: need to split this up into delegate classes
export class ZylemGame<TGlobals extends BaseGlobals> {
	id: string;
	initialGlobals = {} as TGlobals;

	// TODO: these should be unecessary given a delegate or inherited from base node
	customSetup: ((params: SetupContext<ZylemGame<TGlobals>, TGlobals>) => void) | null = null;
	customStageLoaded: ((event: StageLoadedEvent) => void) | null = null;
	customUpdate: ((params: UpdateContext<ZylemGame<TGlobals>, TGlobals>) => void) | null = null;
	customDestroy: ((params: DestroyContext<ZylemGame<TGlobals>, TGlobals>) => void) | null = null;

	stages: Stage[] = [];
	stageMap: Map<string, Stage> = new Map();
	currentStageId = '';

	previousTimeStamp: number = 0;
	totalTime = 0;

	timer: Timer;
	inputManager: InputManager;
	private spriteCursor?: SpriteCursor;

	wrapperRef: Game<TGlobals>;
	globalInputConfig: GameInputConfig | undefined;
	defaultCamera: ZylemCamera | null = null;
	/** Shared renderer manager for all stages */
	rendererManager: RendererManager | null = null;
	container: HTMLElement | null = null;
	canvas: HTMLCanvasElement | null = null;
	aspectRatioDelegate: AspectRatioDelegate | null = null;
	resolvedConfig: GameConfig | null = null;
	gameCanvas: GameCanvas | null = null;
	private stageCover: StageCover | null = null;
	private animationFrameId: number | null = null;
	private isDisposed = false;
	/**
	 * True while a `loadStage` is in progress. Used to reject re-entrant stage
	 * navigation (e.g. a button press during a transition), which would race
	 * two loads on `stageMap`/the render loop and, because `currentStageId` is
	 * transiently `''`, misresolve the target stage.
	 */
	private loadInFlight = false;
	/**
	 * True once `start()` has been invoked for this game's initial stage.
	 * Used by `loadStage` to decide whether to drive the stage's `_setup`
	 * lifecycle directly (for subsequent stages loaded via `nextStage`
	 * / `loadStage`) or defer to `start()` (for the very first stage).
	 */
	private hasStarted = false;
	private debugDelegate: GameDebugDelegate | null = null;
	private loadingDelegate: GameLoadingDelegate = new GameLoadingDelegate();
	private rendererObserver: GameRendererObserver = new GameRendererObserver();
	private eventBusUnsubscribes: (() => void)[] = [];
	private thumbnailUnsubscribes: (() => void)[] = [];
	/** Serialized last-published game config, for dirty-checking resize churn. */
	private lastPublishedGameConfig: string | null = null;
	/** Editor ↔ game bridge adapter (RAF-coalesced publishes, command intake). */
	private gameBridge = new GameBridge();
	/** Director mode's in-game cutscene preview, driven over the bridge. */
	private cutscenePreview = new CutscenePreviewController(
		() => this.currentStage()?.wrappedStage ?? null,
		(status) => this.gameBridge.publishCutsceneStatus(status),
		{},
		(view) => this.gameBridge.publishCutsceneView(view),
	);
	/** Stops republishing the entity catalog on registry changes. */
	private catalogUnsubscribe: (() => void) | null = null;
	private readonly gameUpdateParams = {} as UpdateContext<
		ZylemGame<TGlobals>,
		TGlobals
	>;
	private readonly stageSetupParams = {} as SetupContext<ZylemStage, TGlobals>;
	private readonly stageUpdateParams = {} as UpdateContext<ZylemStage, TGlobals>;
	private readonly frameCallback = (timestamp: number) => this.loop(timestamp);
	private readonly sourceOptions: ZylemGameOptions<TGlobals>;
	private displayRuntime: ResolveGameConfigRuntime;

	static FRAME_LIMIT = 120;
	static FRAME_DURATION = 1000 / ZylemGame.FRAME_LIMIT;
	static MAX_DELTA_SECONDS = 1 / 30;

	constructor(
		options: ZylemGameOptions<TGlobals>,
		wrapperRef: Game<TGlobals>,
		displayRuntime: ResolveGameConfigRuntime = {},
	) {
		this.wrapperRef = wrapperRef;
		this.timer = new Timer();
		this.timer.connect(document);
		this.sourceOptions = { ...options };
		this.displayRuntime = { ...displayRuntime };

		const config = resolveGameConfig(options as any, this.displayRuntime);

		this.globalInputConfig = config.input;
		this.id = config.id;
		this.stages = (config.stages as any) || [];
		this.container = config.container;
		this.canvas = config.canvas ?? null;
		this.resolvedConfig = config;
		this.loadGameCanvas(config);
		this.container = this.gameCanvas?.container ?? this.container;
		this.inputManager = new InputManager(config.input, {
			targetElement: this.gameCanvas?.getOverlayContainer(),
			mouseTargetElement: this.gameCanvas?.container,
			displayRuntime: this.displayRuntime,
		});
		this.loadDebugOptions(options);
		this.setGlobals(options);
		this.gameBridge.connect({
			navigation: () => this.currentStage()?.wrappedStage?.navigation ?? null,
			resolveEntity: (uuid) =>
				(this.currentStage()?.wrappedStage?.entityDelegate.childrenMap.get(uuid)
					?? null) as GameEntity<any> | null,
			setStageVariable: (key, value) => {
				const stageState = this.currentStage()?.wrappedStage?.state;
				if (stageState) {
					stageState.variables[key] = value;
				}
			},
			createEntity: (typeId, props, pose) => {
				this.createCatalogEntity(typeId, props, pose);
			},
			applySceneOperation: (op, direction) => {
				this.currentStage()?.wrappedStage?.debugDelegate?.applySceneOperation(
					op,
					direction,
				);
			},
			pickEntity: (ndc) => this.pickEntityAtNdc(ndc),
			cutscene: this.cutscenePreview,
			cameraPose: () => this.cutscenePreview.cameraPose(),
			levelSync: (payload) => {
				this.currentStage()?.wrappedStage?.debugDelegate?.syncLevel(payload);
			},
			levelPlay: (document) => {
				this.currentStage()?.wrappedStage?.debugDelegate?.playLevel(document, 'editor');
			},
			levelClose: () => {
				const stage = this.currentStage();
				const level = stage?.getLevelDocument();
				const delegate = stage?.wrappedStage?.debugDelegate;
				if (level) delegate?.playLevel(level, 'editor');
				else delegate?.closeLevel();
			},
			applySwatches: (payload) => {
				const delegate = this.currentStage()?.wrappedStage?.debugDelegate;
				if (delegate) return delegate.applySwatches(payload);
				return {
					results: payload.uuids.flatMap((uuid) =>
						payload.swatches.map((swatch) => ({
							uuid,
							kind: swatch.kind,
							source: swatch.source,
							ok: false,
							reason: 'entity-not-found' as const,
						})),
					),
					entries: [],
				};
			},
		});
		this.publishEntityCatalog();
		this.catalogUnsubscribe = onEntityRegistryChanged(() =>
			this.publishEntityCatalog(),
		);
	}

	/**
	 * Raycast at normalized device coordinates (editor `entity:pick`) and
	 * describe the hit the same way the entity list does, so a consumer can
	 * show name, type, and pose for whatever is under the pointer.
	 */
	private pickEntityAtNdc(ndc: BridgeNdc): EntitySummaryPayload | null {
		const stage = this.currentStage()?.wrappedStage;
		const hit = stage?.debugDelegate?.pickAtNdc(ndc.x, ndc.y);
		if (!stage || !hit) return null;
		const entity = stage.entityDelegate.childrenMap.get(hit.uuid) as
			| (GameEntity<any> & { constructor: unknown })
			| undefined;
		if (!entity) return null;
		// Managed-render entities are excluded from the list, but a pick on one
		// is still a real hit; fall back to a minimal summary.
		return (
			this.buildEntitySummary(entity) ?? {
				uuid: hit.uuid,
				name: hit.name || 'Unnamed',
				type: entityTypeName(entity),
				position: readEntityPose(entity).position,
				rotation: readEntityPose(entity).rotation,
				scale: readEntityScale(entity),
			}
		);
	}

	/** Publish the placeable entity types the editor's Add palette lists. */
	private publishEntityCatalog(): void {
		this.gameBridge.publishCatalog(buildCatalogDescriptors());
	}

	/** Spawn a catalog type programmatically (editor `entity:create`). */
	private createCatalogEntity(
		typeId: string,
		props: Record<string, unknown> | undefined,
		pose: BridgePose | undefined,
	): void {
		const stage = this.currentStage()?.wrappedStage;
		const registration = getEntityType(typeId);
		if (!stage || !registration) return;

		const position = pose?.position ?? { x: 0, y: 0, z: 0 };
		const node = registration.create({
			position,
			props: { ...(registration.defaultProps ?? {}), ...(props ?? {}) },
		});
		if (!node) return;

		void Promise.resolve(node)
			.then(async (resolved) => {
				if (!resolved) return;
				await stage.entityDelegate.spawnEntity(resolved);
				publishSceneOperation({
					opId: nanoid(10),
					kind: 'create',
					label: `Add ${registration.label}`,
					entries: [
						{
							uuid: resolved.uuid,
							typeId,
							...(props && Object.keys(props).length > 0 ? { props } : {}),
						},
					],
				});
			})
			.catch((error) => {
				console.error('entity:create failed', error);
			});
	}

	setDisplayRuntime(runtime: ResolveGameConfigRuntime): void {
		this.displayRuntime = { ...runtime };
		const nextConfig = resolveGameConfig(this.sourceOptions as any, this.displayRuntime);
		this.resolvedConfig = nextConfig;
		this.rendererObserver.setConfig(nextConfig);
		this.gameCanvas?.setAspectRatio(nextConfig.aspectRatio);
		this.inputManager.setDisplayRuntime(this.displayRuntime);
		this.publishGameConfig();
	}

	loadGameCanvas(config: GameConfig) {
		this.gameCanvas = new GameCanvas({
			id: config.id,
			container: config.container,
			containerId: config.containerId,
			canvas: this.canvas ?? undefined,
			bodyBackground: config.bodyBackground,
			fullscreen: config.fullscreen,
			aspectRatio: config.aspectRatio,
		});
		this.gameCanvas.applyBodyBackground();
		this.gameCanvas.mountCanvas();
		this.gameCanvas.centerIfFullscreen();
		
		// Setup renderer observer
		this.rendererObserver.setGameCanvas(this.gameCanvas);
		if (this.resolvedConfig) {
			this.rendererObserver.setConfig(this.resolvedConfig);
		}
		if (this.container) {
			this.rendererObserver.setContainer(this.container);
		}
		
		// Subscribe to event bus for stage loading events
		this.subscribeToEventBus();
	}

	loadDebugOptions(options: ZylemGameOptions<TGlobals>) {
		if (options.debug !== undefined) {
			debugState.enabled = Boolean(options.debug);
		}
		this.debugDelegate = new GameDebugDelegate();
	}

	/** Whether a stage load is currently in progress. */
	isLoading(): boolean {
		return this.loadInFlight;
	}

	isTransitioning(): boolean {
		return Boolean(this.stageCover || this.rendererManager?.transitionActive);
	}

	async loadStage(
		stage: Stage,
		stageIndex: number = 0,
		transition?: StageTransitionConfig,
	): Promise<void> {
		if (this.isDisposed) return;
		if (this.loadInFlight) {
			console.warn('loadStage ignored: a stage load is already in progress');
			return;
		}
		this.loadInFlight = true;
		let coverCompleted = false;
		try {
			// A cover can be interactive before the next renderer or stage exists.
			const { cursor } = this.inputFor(stage);
			if (cursor && cursor.loading) this.applyCursor(stage, cursor);
			else this.spriteCursor?.configure(false);
			const outgoing = this.currentStage();
			if (transition?.cover && outgoing && this.gameCanvas && this.hasStarted) {
				const cover = new StageCover(this.gameCanvas, transition.cover, resolveStageTransition(transition));
				await this.loadUnderCover(cover, outgoing, stage, stageIndex);
				coverCompleted = !this.isDisposed;
			} else {
				if (transition?.cover?.prepare) await transition.cover.prepare(new AbortController().signal);
				if (!this.isDisposed) await this.performLoadStage(stage, stageIndex, transition?.cover ? undefined : transition);
			}
		} finally {
			this.loadInFlight = false;
			const active = this.currentStage();
			if (active) {
				this.applyCursor(active, this.inputFor(active).cursor);
			} else {
				// A failed initial load has no stage to own the cursor's listeners.
				this.spriteCursor?.dispose();
				this.spriteCursor = undefined;
			}
		}
		// Only the outer load knows whether a covered destination succeeded
		// or had to restore the outgoing stage. Startup runs setup separately.
		if (this.hasStarted) this.notifyStageLoaded(stage);
		if (coverCompleted) transition?.onComplete?.();
	}

	private notifyStageLoaded(stage: Stage): void {
		if (this.isDisposed || !stage.wrappedStage || this.currentStage() !== stage) return;
		this.customStageLoaded?.({
			stage,
			stageId: this.currentStageId,
			stageIndex: this.stages.indexOf(stage),
		});
	}

	private async loadUnderCover(cover: StageCover, outgoing: Stage, next: Stage, index: number) {
		this.stageCover = cover;
		const originalRuntime = outgoing.wrappedStage;
		try {
			await cover.animate(outgoing, 'close');
			await cover.prepare();
			await this.performLoadStage(next, index);
			if (this.isDisposed) return;
			await next.whenLevelReady();
			next.wrappedStage?.cameraManagerRef?.update(0);
			await cover.animate(next, 'open');
		} catch (error) {
			if (this.isDisposed) return;
			// A failed preload preserves the live world. A failed mount needs
			// a fresh instance of the outgoing stage before the cover reopens.
			if (this.currentStage() !== outgoing || outgoing.wrappedStage !== originalRuntime) {
				await this.performLoadStage(outgoing, this.stages.indexOf(outgoing));
			}
			await cover.animate(outgoing, 'open');
			throw error;
		} finally {
			cover.dispose();
			this.stageCover = null;
		}
	}

	private async performLoadStage(
		stage: Stage,
		stageIndex: number = 0,
		transition?: StageTransitionConfig,
	): Promise<void> {
		const resolved = transition ? resolveStageTransition(transition) : null;
		// A previewed cutscene belongs to the outgoing stage's camera.
		this.cutscenePreview.releaseStage();
		const outgoing = this.currentStage() ?? null;
		const outgoingRuntime = outgoing?.wrappedStage ?? null;
		const outgoingScene = outgoingRuntime?.scene?.scene ?? null;
		const outgoingCamera =
			outgoingRuntime?.cameraManagerRef?.primaryCamera?.camera
			?? outgoingRuntime?.cameraRef?.camera
			?? null;
		// A transition needs an initialized renderer and a live outgoing stage
		// to blend from (the initial stage load has neither).
		const canTransition = Boolean(
			resolved
			&& this.rendererManager?.initialized
			&& outgoing
			&& outgoingScene
			&& outgoingCamera,
		);

		if (canTransition) {
			// Freeze the outgoing stage's final frame before tearing it
			// down; the blend starts once the new stage renders.
			this.rendererManager!.beginSnapshotTransition(resolved!, outgoingScene!, outgoingCamera!);
		}
		this.unloadCurrentStage();

		const config = stage.options[0] as any;
		
		// Subscribe to stage loading events via delegate
		this.loadingDelegate.wireStageLoading(stage, stageIndex);

		// Lazily create the shared renderer manager. game-lib always renders
		// with WebGPU (Three.js keeps its own internal WebGL2 fallback).
		if (!this.rendererManager) {
			this.rendererManager = new RendererManager();
			await this.rendererManager.initRenderer();
		}

		entityThumbnailCache.setRenderer(this.rendererManager.renderer);

		// Start stage loading with shared renderer manager
		try {
			await stage.load(this.id, config?.camera as ZylemCamera | null, this.rendererManager, stageIndex);
		} catch (error) {
			this.unloadStage(stage);
			throw error;
		}
		if (this.isDisposed) {
			this.unloadStage(stage);
			return;
		}

		this.stageMap.set(stage.wrappedStage!.uuid, stage);
		this.currentStageId = stage.wrappedStage!.uuid;
		this.defaultCamera = stage.wrappedStage!.cameraRef!;

		this.wireEntityThumbnails(stage);
		
		// Trigger renderer observer with renderer manager
		this.rendererObserver.setStage(stage.wrappedStage ?? null);
		if (this.rendererManager) {
			this.rendererObserver.setRendererManager(this.rendererManager);
		}

		// Apply merged input configuration (global + stage overrides)
		this.applyInputConfig(stage);

		// Wire callback so runtime changes to stage input config take effect immediately
		stage.onInputConfigChanged = () => this.applyInputConfig(stage);
		stage.onLevelDocumentChanged = () =>
			this.gameBridge.publishLevelSource(this.currentStageId, stage.getLevelDocument());

		// For stages loaded AFTER `start()` has already run (e.g. via
		// `game.nextStage()` or a direct `loadStage` call), drive the
		// stage's `_setup` lifecycle here. Without this, only the initial
		// stage ever got `StageDebugDelegate`, `onSetup` callbacks, etc.
		// The initial stage is still routed through `start()` unchanged.
		if (this.hasStarted && stage.wrappedStage && !stage.wrappedStage.hasSetup) {
			const params = this.params();
			const setupParams = { ...this.stageSetupParams };
			setupParams.inputs = params.inputs;
			setupParams.globals = params.globals;
			setupParams.camera = params.camera;
			setupParams.stage = params.stage;
			setupParams.game = params.game;
			setupParams.me = stage.wrappedStage;
			stage.start(setupParams);
		}

		// Publish config + full stage snapshot so the editor receives initial state
		this.publishGameConfig();
		this.publishStageSnapshot();
		// A cutscene the editor loaded while no stage was up can start now.
		this.cutscenePreview.stageReady();
	}

	private inputFor(stage: Stage): GameInputConfig {
		const options = stage.options[0] as StageConfigLike | undefined;
		return mergeInputConfigs(
			this.globalInputConfig ?? {},
			stage.wrappedStage?.state?.input ?? options?.input ?? {},
			stage.inputConfig ?? {},
		);
	}

	applyInputConfig(stage: Stage): void {
		const merged = this.inputFor(stage);
		this.inputManager.configure(merged, this.stageCover !== null);
		if (!this.loadInFlight) this.applyCursor(stage, merged.cursor);
	}

	private applyCursor(stage: Stage, config: GameInputConfig['cursor']): void {
		const display = this.gameCanvas;
		if (!config || !display || this.isDisposed) {
			this.spriteCursor?.configure(false);
			return;
		}
		const cursor = this.spriteCursor ??= new SpriteCursor(display.canvas, display.getOverlayContainer());
		const pointer = stage.wrappedStage?.pointerDelegate;
		cursor.configure(config, this.loadInFlight ? display.container : display.canvas);
		if (!this.loadInFlight && cursor.position) pointer?.setPointerPosition(cursor.position);
		cursor.setState(this.loadInFlight ? 'loading' : stage.cursorState, pointer?.isHovering ?? false);
	}

	/**
	 * Update the game-level global input config and re-apply to the current stage.
	 * Preserves any built-in `mobile.controls` declared on the game config as a
	 * base layer so runtime keyboard/mouse swaps do not drop virtual touch controls.
	 */
	setGlobalInputConfig(config: GameInputConfig): void {
		const mobileControls = resolveMobileControlsInput((this.sourceOptions as any)?.mobile?.controls);
		this.globalInputConfig = mobileControls
			? mergeInputConfigs(mobileControls, config)
			: config;
		const stage = this.currentStage();
		if (stage) {
			this.applyInputConfig(stage);
		}
	}

	unloadCurrentStage() {
		if (!this.currentStageId) return;
		const current = this.getStage(this.currentStageId);
		if (!current) return;
		this.unloadStage(current);
	}

	private unloadStage(current: Stage) {
		if (!this.loadInFlight) this.spriteCursor?.configure(false);
		this.clearEntityThumbnailWiring();
		entityThumbnailCache.clear();

		// Disconnect input config callback from outgoing stage
		current.onInputConfigChanged = null;
		delete current.onLevelDocumentChanged;

		if (current?.wrappedStage) {
			try {
				current.wrappedStage.nodeDestroy({
					me: current.wrappedStage,
					globals: state.globals as unknown as TGlobals,
				});
			} catch (e) {
				console.error('Failed to destroy previous stage', e);
			}
			// Clear the Stage wrapper's reference to the destroyed stage
			current.wrappedStage = null;
		}

		// Dispose Stage wrapper event delegate to prevent listener accumulation
		current.dispose();
		
		// Remove from stage map
		this.stageMap.delete(this.currentStageId);
		
		// Reset game state
		this.currentStageId = '';
		this.defaultCamera = null;
		
		// Reset renderer observer for stage transitions
		this.rendererObserver.reset();
	}

	setGlobals(options: ZylemGameConfig<Stage, ZylemGame<TGlobals>, TGlobals>) {
		this.initialGlobals = { ...(options.globals as TGlobals) };
		for (const variable in this.initialGlobals) {
			const value = this.initialGlobals[variable];
			if (value === undefined) {
				console.error(`global ${variable} is undefined`);
			}
			setGlobal(variable, value);
		}
	}

	params(): UpdateContext<ZylemGame<TGlobals>, TGlobals> {
		const stage = this.currentStage();
		const delta = this.timer.getDelta();
		const inputs = this.inputManager.getInputs(delta);
		const camera = stage?.wrappedStage?.cameraRef || this.defaultCamera;

		const params = this.gameUpdateParams;
		params.delta = delta;
		params.inputs = inputs;
		params.globals = getGlobals<TGlobals>();
		params.me = this;
		params.camera = camera!;
		params.stage = stage as any;
		params.game = this.wrapperRef;
		return params;
	}

	start() {
		const stage = this.currentStage();
		const params = this.params();
		const setupParams = this.stageSetupParams;
		setupParams.inputs = params.inputs;
		setupParams.globals = params.globals;
		setupParams.camera = params.camera;
		setupParams.stage = params.stage;
		setupParams.game = params.game;
		setupParams.me = stage!.wrappedStage as ZylemStage;
		stage!.start(setupParams);
		if (this.customSetup) {
			this.customSetup(params);
		}
		this.hasStarted = true;
		this.notifyStageLoaded(stage!);
		if (!this.isDisposed) this.loop(0);
	}

	/**
	 * Execute a single frame update.
	 * This method can be called directly for testing or from the game loop.
	 * @param deltaTime Optional delta time in seconds. If not provided, uses timer delta.
	 */
	step(deltaTime?: number): void {
		if (this.stageCover) {
			// Consume button edges during the handoff without running any gameplay.
			this.inputManager.getInputs(deltaTime ?? this.timer.getDelta());
			return;
		}
		const stage = this.currentStage();
		if (!stage || !stage.wrappedStage) return;

		const params = this.params();
		const delta = deltaTime !== undefined ? deltaTime : params.delta;
		const clampedDelta = Math.min(Math.max(delta, 0), ZylemGame.MAX_DELTA_SECONDS);
		params.delta = clampedDelta;

		if (this.customUpdate) {
			this.customUpdate(params);
		}

		// The game update callback may have triggered a stage change (e.g.
		// `game.nextStage()` with a transition, which synchronously detaches
		// the current stage). If so, don't push an update into the now-detached
		// or not-yet-loaded stage this frame.
		const activeStage = this.currentStage();
		if (this.stageCover || activeStage !== stage || !activeStage?.wrappedStage) {
			this.totalTime += clampedDelta;
			state.time = this.totalTime;
			return;
		}

		const stageParams = this.stageUpdateParams;
		stageParams.delta = params.delta;
		stageParams.inputs = params.inputs;
		stageParams.globals = params.globals;
		stageParams.camera = params.camera;
		stageParams.stage = params.stage;
		stageParams.game = params.game;
		stageParams.me = stage.wrappedStage as ZylemStage;
		stage.wrappedStage?.nodeUpdate(stageParams);

		this.totalTime += clampedDelta;
		state.time = this.totalTime;
	}

	loop(timestamp: number) {
		this.debugDelegate?.begin();
		if (!isPaused()) {
			this.timer.update(timestamp);
			this.step();
			this.previousTimeStamp = timestamp;
		}
		this.debugDelegate?.end();
		this.outOfLoop();
		// Outside the pause check: the transform tool pauses the simulation, and
		// its drags still have to reach the editor's fields.
		this.gameBridge.publishSelectedPoses();
		if (!this.stageCover) this.cutscenePreview.frame();
		if (!this.isDisposed) {
			this.animationFrameId = requestAnimationFrame(this.frameCallback);
		}
	}

	dispose() {
		this.isDisposed = true;
		this.stageCover?.dispose();
		this.cutscenePreview.unload();
		this.catalogUnsubscribe?.();
		this.catalogUnsubscribe = null;
		this.gameBridge.disconnect();
		if (this.animationFrameId !== null) {
			cancelAnimationFrame(this.animationFrameId);
			this.animationFrameId = null;
		}

		this.unloadCurrentStage();

		if (this.debugDelegate) {
			this.debugDelegate.dispose();
			this.debugDelegate = null;
		}

		this.eventBusUnsubscribes.forEach(unsub => unsub());
		this.eventBusUnsubscribes = [];
		this.loadingDelegate.dispose();

		this.rendererObserver.dispose();

		this.inputManager.dispose();
		this.spriteCursor?.dispose();
		this.spriteCursor = undefined;

		// Dispose the shared renderer manager
		if (this.rendererManager) {
			entityThumbnailCache.setRenderer(null);
			this.rendererManager.dispose();
			this.rendererManager = null;
		}
		entityThumbnailCache.clear();

		// The bridge lives on globalThis, so retained hydration state would
		// otherwise outlive this game and leak into the next one.
		getZylemBridge().channel.reset();

		this.timer.dispose();

		if (this.customDestroy) {
			this.customDestroy({
				me: this,
				globals: state.globals as unknown as TGlobals
			});
		}
		resetGlobals();
	}

	outOfLoop() {
		const currentStage = this.currentStage();
		if (!currentStage) return;
		currentStage.wrappedStage!.outOfLoop();
		if (!this.loadInFlight) {
			this.spriteCursor?.setState(currentStage.cursorState, currentStage.wrappedStage!.pointerDelegate.isHovering);
		}
	}

	getStage(id: string) {
		return this.stageMap.get(id);
	}

	currentStage() {
		return this.getStage(this.currentStageId);
	}

	/**
	 * Subscribe to loading events from the game.
	 * Events include stage context (stageName, stageIndex).
	 * @param callback Invoked for each loading event
	 * @returns Unsubscribe function
	 */
	onLoading(callback: (event: GameLoadingEvent) => void): () => void {
		return this.loadingDelegate.onLoading(callback);
	}

	/**
	 * Build the stage config payload for the current stage.
	 */
	private buildStageConfigPayload(): StageConfigPayload | null {
		const stage = this.currentStage();
		if (!stage?.wrappedStage) return null;

		const state = stage.wrappedStage.state;
		const bgColor = state.backgroundColor;
		const colorStr = typeof bgColor === 'string' ? bgColor : `#${bgColor.getHexString()}`;

		return {
			id: stage.wrappedStage.uuid,
			uuid: stage.uuid,
			name: state.name,
			metadata: state.metadata,
			backgroundColor: colorStr,
			backgroundImage: state.backgroundImage,
			gravity: {
				x: state.gravity.x,
				y: state.gravity.y,
				z: state.gravity.z,
			},
			inputs: state.inputs,
			variables: state.variables,
		};
	}

	/**
	 * Build a bridge entity summary for one entity, or null for entities on
	 * the managed render path (instanced packs/bundles), which can number in
	 * the thousands and are not useful in the editor panel.
	 */
	private buildEntitySummary(child: {
		uuid: string;
		name?: string;
		constructor: unknown;
		options?: { editorOwned?: boolean; position?: Vec3Input };
	}): EntitySummaryPayload | null {
		if (child.options?.editorOwned) return null;
		if (usesManagedRenderPath((child as { options?: unknown }).options as any)) {
			return null;
		}

		// The pose lives in the simulation, not on the entity. One that has not
		// spawned yet has no live pose, so it reports where it will spawn.
		const pose = readLiveEntityPose(child);
		const position = pose?.position ?? normalizeVec3(child.options?.position, VEC3_ZERO);
		const rotation = pose?.rotation ?? { x: 0, y: 0, z: 0 };
		// Scale lives on the render object rather than the entity, so read it the
		// same way `entity:transform` writes it.
		const scale = pose?.scale ?? readEntityScale(child);
		// The gizmo and undo entries work in quaternions; Euler angles are only
		// for the inspector fields, and round-tripping through them drifts.
		const quaternion = pose?.quaternion;

		const thumb = entityThumbnailCache.get(child.uuid);
		const levelPlacement = actorPlacements.get(child);

		return {
			uuid: child.uuid,
			...(levelPlacement && { levelPlacement }),
			name: child.name || 'Unnamed',
			type: entityTypeName(child),
			position,
			rotation,
			scale,
			quaternion,
			thumbnail: thumb?.dataUrl ?? null,
			bounds: thumb?.bounds,
			hud: isHudEntity(child) || undefined,
		};
	}

	/**
	 * Build the full entities payload for the current stage.
	 */
	private buildEntitiesPayload(): EntitySummaryPayload[] {
		const stage = this.currentStage();
		if (!stage?.wrappedStage) return [];

		const entities: EntitySummaryPayload[] = [];
		stage.wrappedStage.entityDelegate.childrenMap.forEach((child) => {
			const summary = this.buildEntitySummary(child as any);
			if (summary) entities.push(summary);
		});
		return entities;
	}

	/**
	 * Generate entity thumbnails as entities become available, streaming
	 * upserts/thumbnails/removals to the editor through the bridge
	 * (RAF-coalesced, merged by uuid).
	 *
	 * All of this work exists only to feed the editor, and thumbnails in
	 * particular cost an offscreen render plus a pixel readback on the shared
	 * renderer. Each publisher therefore checks the bridge for a live listener
	 * first, and a late-connecting editor is backfilled from
	 * {@link wireEditorBackfill}.
	 */
	private wireEntityThumbnails(stage: Stage): void {
		this.clearEntityThumbnailWiring();
		if (!stage.wrappedStage) return;

		const children = stage.wrappedStage.entityDelegate.childrenMap;
		const queueThumbnail = (child: { uuid: string; group?: any; mesh?: any; options?: any }) => {
			if (child.options?.editorOwned) return;
			// Managed-render entities (instanced packs / bundles) can number in
			// the thousands and are visually identical; per-entity offscreen
			// thumbnail renders + PNG encodes would swamp the main thread.
			if (usesManagedRenderPath(child.options)) return;
			const object = child.group ?? child.mesh ?? null;
			if (!object) return;
			const catalog = actorPlacements.has(child);
			void entityThumbnailCache.ensure(child.uuid, object, { catalog }).then((result) => {
				if (result && !this.isDisposed && children.get(child.uuid) === child && this.currentStage() === stage) {
					this.gameBridge.queueThumbnails([{
						uuid: child.uuid,
						url: result.dataUrl,
						bounds: result.bounds,
					}]);
				}
			});
		};

		const unsubAdded = stage.wrappedStage.onEntityAdded((child) => {
			if (this.gameBridge.wantsEntityUpdates()) {
				const summary = this.buildEntitySummary(child as any);
				if (summary) {
					this.gameBridge.queueEntityUpsert([summary]);
				}
			}
			if (this.gameBridge.wantsThumbnails()) queueThumbnail(child);
		}, { replayExisting: true });
		this.thumbnailUnsubscribes.push(unsubAdded);

		const onModelLoaded = (payload: { entityId: string; success: boolean }) => {
			if (!payload.success) return;
			const child = stage.wrappedStage?.entityDelegate.childrenMap.get(payload.entityId);
			if (child) {
				entityThumbnailCache.invalidate(payload.entityId);
				if (this.gameBridge.wantsThumbnails()) queueThumbnail(child);
			}
		};
		zylemEventBus.on('entity:model:loaded', onModelLoaded);
		this.thumbnailUnsubscribes.push(() => {
			zylemEventBus.off('entity:model:loaded', onModelLoaded);
		});

		const onDestroyed = (payload: { entityId: string }) => {
			// Always invalidate, even with no editor attached: the cache would
			// otherwise retain a PNG for every entity the game ever spawned.
			entityThumbnailCache.invalidate(payload.entityId);
			if (this.gameBridge.wantsEntityUpdates()) {
				this.gameBridge.queueEntityRemoved([payload.entityId]);
			}
		};
		zylemEventBus.on('entity:destroyed', onDestroyed);
		this.thumbnailUnsubscribes.push(() => {
			zylemEventBus.off('entity:destroyed', onDestroyed);
		});

		this.wireEditorBackfill(stage, queueThumbnail);
	}

	/**
	 * Republish the current stage when an editor subscribes after the game
	 * started. Without this, entities added while nothing was listening would
	 * never appear, since the per-entity publishers were skipped.
	 */
	private wireEditorBackfill(stage: Stage, queueThumbnail: (child: { uuid: string }) => void): void {
		const unsubscribe = this.gameBridge.onEditorAttached(() => {
			if (this.isDisposed || this.currentStage() !== stage) return;
			// A newly attached editor has seen nothing, so bypass dirty-checking.
			this.lastPublishedGameConfig = null;
			this.publishGameConfig();
			this.publishStageSnapshot();
			for (const child of stage.wrappedStage?.entityDelegate.childrenMap.values() ?? []) {
				queueThumbnail(child);
			}
		});
		this.thumbnailUnsubscribes.push(unsubscribe);
	}

	private clearEntityThumbnailWiring(): void {
		this.thumbnailUnsubscribes.forEach((fn) => {
			try {
				fn();
			} catch { /* noop */ }
		});
		this.thumbnailUnsubscribes = [];
	}

	private buildGameConfigPayload(): GameConfigPayload | null {
		if (!this.resolvedConfig) return null;
		return {
			id: this.resolvedConfig.id,
			aspectRatio: this.resolvedConfig.aspectRatio,
			fullscreen: this.resolvedConfig.fullscreen,
			bodyBackground: this.resolvedConfig.bodyBackground,
			internalResolution: this.resolvedConfig.internalResolution,
			debug: this.resolvedConfig.debug,
		};
	}

	/** Publish the resolved display config over the bridge. */
	/**
	 * Publish the display config, skipping unchanged payloads. The
	 * `ResizeObserver` on `<zylem-game>` funnels into `setDisplayRuntime`, which
	 * fires on every layout tick even when nothing about the config moved.
	 */
	private publishGameConfig(): void {
		const config = this.buildGameConfigPayload();
		if (!config) return;

		const serialized = JSON.stringify(config);
		if (serialized === this.lastPublishedGameConfig) return;
		this.lastPublishedGameConfig = serialized;
		this.gameBridge.publishConfig(config);
	}

	/** Publish a full stage snapshot (config + entity list) over the bridge. */
	private publishStageSnapshot(): void {
		this.gameBridge.publishStageSnapshot({
			stage: this.buildStageConfigPayload(),
			entities: this.buildEntitiesPayload(),
		});
		this.gameBridge.publishLevelSource(this.currentStageId, this.currentStage()?.getLevelDocument() ?? null);
	}

	/**
	 * Subscribe to the game event bus for stage loading and state events,
	 * mirroring global-variable updates to the editor over the bridge.
	 */
	private subscribeToEventBus(): void {
		this.eventBusUnsubscribes.push(
			this.loadingDelegate.onLoading(({ type, progress, stageUuid, stageName, stageIndex }) => {
				this.gameBridge.publishLoading({ phase: type, progress, stageUuid, stageName, stageIndex });
			}),
			gameEventBus.on('game:state:updated', (payload: GameStateUpdatedPayload) => {
				this.gameBridge.publishVariable({
					path: payload.path,
					value: payload.value,
					previousValue: payload.previousValue,
				});
			}),
		);
	}
}
