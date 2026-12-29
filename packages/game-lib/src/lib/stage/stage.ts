/**
 * The user-facing stage handle and its fluent authoring API.
 *
 * `Stage` is the durable, author-time wrapper game code holds onto: it stores
 * options, pending entities, and lifecycle/loading callbacks, then constructs
 * and drives a fresh internal `ZylemStage` on each `load()`. Exists to give a
 * stable, ergonomic surface (`add`, `onSetup/onUpdate/onDestroy`, camera, input,
 * and event helpers) that survives stage reloads, while `ZylemStage` owns the
 * disposable per-load runtime. `createStage(...)` is the entry point.
 */
import { MathUtils } from 'three';
import { LevelReadiness } from '../level/level-readiness';
import { isConfigObject } from '../core/utility/options-parser';
import { BaseNode } from '../core/base-node';
import { DestroyFunction, SetupContext, SetupFunction, UpdateFunction } from '../core/base-node-life-cycle';
import { LoadingEvent, StageOptionItem, StageOptions, ZylemStage, ZylemStageConfig } from './zylem-stage';
import { ZylemCamera } from '../camera/zylem-camera';
import { CameraWrapper } from '../camera/camera';
import { RendererManager } from '../camera/renderer-manager';
import { trackSetup } from '../core/setup-readiness';
import { assetManager } from '../core/asset-manager';
import { stageState } from './stage-state';
import { getStageOptions } from './stage-default';
import { resolveGLTFLoaderConfig } from './stage-config';
import { EntityTypeMap } from '../types/entity-type-map';
import { EventEmitterDelegate, zylemEventBus, type StageEvents } from '../events';
import { GameInputConfig } from '../game/game-interfaces';
import { mergeInputConfigs } from '../input/input-presets';
import type { EntityRepresentative } from './entity-representative';
import type { ArmPlacementOptions, PlacementSession } from './placement-session';
import { usesManagedRenderPath } from '../graphics/render-category';
import type { BaseEntityInterface } from '../types/entity-types';
import type { BridgeVec3, LevelDocument, StageMetadata } from '@zylem/bridge';

type NodeLike = { create: Function };
type AnyNode = NodeLike | Promise<NodeLike>;
type EntityInput = AnyNode | (() => AnyNode) | (() => Promise<any>);

export class Stage {
	/** Stable across reloads. Each wrappedStage has its own runtime UUID. */
	readonly uuid: string;
	/** Only an explicitly supplied UUID can identify the same stage across sessions. */
	declare readonly authoredUuid?: string;
	readonly name?: string;
	/** Shared with each runtime so measurements survive a stage reload. */
	readonly metadata: StageMetadata;
	wrappedStage: ZylemStage | null;

	/** Navigation for the loaded stage. Null before load or after teardown. */
	get navigation() {
		return this.wrappedStage?.navigation ?? null;
	}
	options: StageOptionItem[] = [];
	// Entities added after construction, consumed on each load
	private _pendingEntities: BaseNode[] = [];

	// Lifecycle callback arrays
	private setupCallbacks: Array<SetupFunction<ZylemStage>> = [];
	private updateCallbacks: Array<UpdateFunction<ZylemStage>> = [];
	private destroyCallbacks: Array<DestroyFunction<ZylemStage>> = [];
	private loadingCallbacks = new Set<(event: LoadingEvent) => void>();

	// Event delegate for dispatch/listen API
	private eventDelegate = new EventEmitterDelegate<StageEvents>();

	/** Per-stage input configuration overrides. Merged with game-level defaults on stage load. */
	inputConfig: GameInputConfig | null = null;
	declare private selectedCursorState?: string | null;

	/** The level every load plays, until {@link closeLevel}. */
	private levelDocument: LevelDocument | null = null;
	/** The authored level supplied to playLevel, independent of the editor's working copy. */
	getLevelDocument(): LevelDocument | null {
		return this.levelDocument;
	}
	/** @internal Notify the active game's editor bridge of a live level replacement. */
	declare onLevelDocumentChanged?: () => void;
	declare private beforeLoadReady?: LevelReadiness;

	/** Placement armed before the runtime stage exists, applied on load. */
	private pendingPlacement: ArmPlacementOptions | null = null;
	private placementGeneration = 0;

	/**
	 * Callback set by the game to trigger input reconfiguration
	 * when this stage's input config changes at runtime.
	 * @internal
	 */
	onInputConfigChanged: (() => void) | null = null;

	constructor(options: StageOptions) {
		this.options = options;
		this.wrappedStage = null;

		// Multiple config arguments merge in order. A camera or entity may also
		// have a name and UUID, but neither supplies the stage's identity.
		const config: Partial<ZylemStageConfig> = Object.assign({}, ...options.filter(isConfigObject));
		const authoredUuid = config.uuid?.trim();
		if (authoredUuid) this.authoredUuid = authoredUuid;
		this.uuid = this.authoredUuid ?? MathUtils.generateUUID();
		this.name = config.name?.trim() || undefined;
		this.metadata = config.metadata ?? {};
		assetManager.prepareGLTFRuntime(resolveGLTFLoaderConfig(config.assetLoaders?.gltf));
	}

	/**
	 * Set composable input configuration for this stage.
	 * Multiple configs are deep-merged (later configs win on key conflicts).
	 * If this stage is currently active, the change takes effect immediately.
	 * @example stage.setInputConfiguration(useArrowsForAxes('p1'), useWASDForDirections('p2'));
	 */
	setInputConfiguration(...configs: GameInputConfig[]): this {
		this.inputConfig = mergeInputConfigs(...configs);
		if (this.onInputConfigChanged) {
			this.onInputConfigChanged();
		}
		return this;
	}

	/** Select a mapped cursor sprite. Pass null to resume hover and press feedback. */
	setCursorState(state: string | null): this {
		this.selectedCursorState = state;
		return this;
	}

	/** The selected sprite, or null while the pointer responds automatically. */
	get cursorState(): string | null {
		return this.selectedCursorState ?? null;
	}

	async load(id: string, camera?: ZylemCamera | CameraWrapper | null, rendererManager?: RendererManager | null, stageIndex = 0) {
		// Stop the old grid before closing the level. Measuring the empty scene
		// during teardown would overwrite the metadata shared by both loads.
		const previous = this.wrappedStage;
		if (previous) {
			previous.pointerDelegate.dispose();
			if (previous.debugDelegate) {
				previous.debugDelegate.dispose();
				previous.debugDelegate = null;
				previous.navigation.clear();
			}
			previous.closeLevel();
		}
		stageState.entities = [];
		// Combine original options with pending entities, then clear pending
		const loadOptions = [
			...this.options,
			...this._pendingEntities,
			{ uuid: this.uuid, name: this.name, metadata: this.metadata },
		];
		this._pendingEntities = [];
		
		this.wrappedStage = new ZylemStage(loadOptions, stageIndex);
		this.wrappedStage.wrapperRef = this;
		// Held by the runtime stage until its setup, which runs after this load.
		if (this.levelDocument) {
			this.wrappedStage.playLevel(this.levelDocument);
		}
		if (this.pendingPlacement) {
			this.wrappedStage.pointerDelegate.arm(this.pendingPlacement);
		}

		const zylemCamera = camera instanceof CameraWrapper ? camera.cameraRef : camera;
		const runtime = this.wrappedStage;
		// Subscribers follow this wrapper across loads. Ignore abandoned runtimes.
		runtime.onLoading(event => {
			if (runtime !== this.wrappedStage) return;
			for (const callback of this.loadingCallbacks) callback(event);
		});
		this.beforeLoadReady?.resolve(runtime.whenLevelReady());
		this.beforeLoadReady = undefined;
		try {
			await runtime.load(id, zylemCamera, rendererManager);
		} catch (error) {
			runtime.closeLevel(error);
			throw error;
		}
		if (runtime !== this.wrappedStage) return;

		// Coalesce entity-list writes: per-add `[...entities, next]` through the
		// valtio proxy is O(n²) and dominates load for large stages. Buffer
		// adds and flush once per microtask. Skip managed-render entities
		// (pack/environment) — thousands of identical instances are not useful
		// in the editor entity list.
		let pendingEntities: Partial<BaseEntityInterface>[] | null = null;
		let flushScheduled = false;
		const flushPendingEntities = () => {
			flushScheduled = false;
			if (!pendingEntities?.length) {
				pendingEntities = null;
				return;
			}
			const batch = pendingEntities;
			pendingEntities = null;
			stageState.entities = [...stageState.entities, ...batch];
		};

		this.wrappedStage!.onEntityAdded((child) => {
			if (usesManagedRenderPath((child as { options?: unknown }).options as any)) {
				return;
			}
			const next = this.wrappedStage!.buildEntityState(child);
			if (!pendingEntities) {
				pendingEntities = [];
			}
			pendingEntities.push(next);
			if (!flushScheduled) {
				flushScheduled = true;
				queueMicrotask(flushPendingEntities);
			}
		}, { replayExisting: true });

		// Apply lifecycle callbacks to wrapped stage
		this.applyLifecycleCallbacks();

	}

	private applyLifecycleCallbacks() {
		if (!this.wrappedStage) return;

		// Compose setup callbacks into a single function
		if (this.setupCallbacks.length > 0) {
			this.wrappedStage.setup = (params) => {
				const extended = { ...params, stage: this } as any;
				this.setupCallbacks.forEach(cb => trackSetup(params.me, cb(extended)));
			};
		}

		// Compose update callbacks
		if (this.updateCallbacks.length > 0) {
			this.wrappedStage.update = (params) => {
				const extended = { ...params, stage: this } as any;
				this.updateCallbacks.forEach(cb => cb(extended));
			};
		}

		// Compose destroy callbacks
		if (this.destroyCallbacks.length > 0) {
			this.wrappedStage.destroy = (params) => {
				const extended = { ...params, stage: this } as any;
				this.destroyCallbacks.forEach(cb => cb(extended));
			};
		}
	}

	async addEntities(entities: BaseNode[]) {
		// Store in pending, don't mutate options
		this._pendingEntities.push(...entities);
		if (!this.wrappedStage) { return; }
		this.wrappedStage!.enqueue(...entities);
	}

	add(...inputs: Array<EntityInput>) {
		this.addToBlueprints(...inputs);
		this.addToStage(...inputs);
	}

	private addToBlueprints(...inputs: Array<EntityInput>) {
		if (this.wrappedStage) { return; }
		// Add to options (persistent) so they're available on reload
		this.options.push(...(inputs as unknown as StageOptionItem[]));
	}

	private addToStage(...inputs: Array<EntityInput>) {
		if (!this.wrappedStage) { return; }
		this.wrappedStage!.enqueue(...(inputs as any));
	}

	start(params: SetupContext<ZylemStage>) {
		if (!this.wrappedStage || this.wrappedStage.hasSetup) {
			return;
		}
		this.wrappedStage.nodeSetup(params);
	}

	// Fluent API for adding lifecycle callbacks
	onUpdate(...callbacks: UpdateFunction<ZylemStage>[]): this {
		this.updateCallbacks.push(...callbacks);
		// If already loaded, recompose the update callback
		if (this.wrappedStage) {
			this.wrappedStage.update = (params) => {
				const extended = { ...params, stage: this } as any;
				this.updateCallbacks.forEach(cb => cb(extended));
			};
		}
		return this;
	}

	onSetup(...callbacks: SetupFunction<ZylemStage>[]): this {
		this.setupCallbacks.push(...callbacks);
		// If already loaded, recompose the setup callback
		if (this.wrappedStage) {
			this.wrappedStage.setup = (params) => {
				const extended = { ...params, stage: this } as any;
				this.setupCallbacks.forEach(cb => trackSetup(params.me, cb(extended)));
			};
		}
		return this;
	}

	onDestroy(...callbacks: DestroyFunction<ZylemStage>[]): this {
		this.destroyCallbacks.push(...callbacks);
		// If already loaded, recompose the destroy callback
		if (this.wrappedStage) {
			this.wrappedStage.destroy = (params) => {
				const extended = { ...params, stage: this } as any;
				this.destroyCallbacks.forEach(cb => cb(extended));
			};
		}
		return this;
	}

	onLoading(callback: (event: LoadingEvent) => void) {
		this.loadingCallbacks.add(callback);
		return () => { this.loadingCallbacks.delete(callback); };
	}

	/**
	 * Find an entity by name on the current stage.
	 * @param name The name of the entity to find
	 * @param type Optional type symbol for type inference (e.g., TEXT_TYPE, SPRITE_TYPE)
	 * @returns The entity if found, or undefined
	 * @example stage.getEntityByName('scoreText', TEXT_TYPE)
	 */
	getEntityByName<T extends symbol | void = void>(
		name: string,
		type?: T
	): T extends keyof EntityTypeMap ? EntityTypeMap[T] | undefined : BaseNode | undefined {
		const entity = this.wrappedStage?.getEntityByName(name);
		return entity as any;
	}

	/**
	 * Play a level document on this stage.
	 *
	 * The stage installs tile layers, solid collision, zones and catalog entities,
	 * and syncs {@link navigation} to the document. The level is ready before
	 * `onSetup` and plays again on each load. For a live replacement, await
	 * {@link whenLevelReady} to use the new level's entities and images.
	 *
	 * @example
	 * stage.playLevel(level);
	 * stage.onSetup(() => {
	 *   void stage.navigation?.bake();
	 * });
	 */
	playLevel(document: LevelDocument): this {
		this.beforeLoadReady?.cancel();
		this.beforeLoadReady = undefined;
		this.levelDocument = document;
		this.wrappedStage?.playLevel(document);
		this.onLevelDocumentChanged?.();
		return this;
	}

	/** Wait for the current level's tile images, actors, and sensors. Start the game to load a queued stage. */
	whenLevelReady(): Promise<void> {
		if (this.wrappedStage) return this.wrappedStage.whenLevelReady();
		if (!this.levelDocument) return Promise.resolve();
		return (this.beforeLoadReady ??= new LevelReadiness()).promise;
	}

	/** Terrain directly below a player or NPC in world space. An unmarked cell has a null tag.
	 * @example const surface = stage.terrainAt(playerPosition); */
	terrainAt(position: BridgeVec3) {
		return this.wrappedStage?.terrainAt(position) ?? null;
	}

	/** Remove the played level, its collision, and its navigation data. Stage entities stay. */
	closeLevel(): this {
		this.beforeLoadReady?.cancel();
		this.beforeLoadReady = undefined;
		this.levelDocument = null;
		this.wrappedStage?.closeLevel();
		this.onLevelDocumentChanged?.();
		return this;
	}

	/**
	 * Follow the cursor with a representative and place an entity on left click.
	 *
	 * Click-to-place, not a drag. A hover area's `onClick` can call this to
	 * pick something up. While the stage has any droppable, the click only
	 * commits over one that accepts `payload`. Otherwise it lands on the
	 * physics hit, or the ground plane. Right click, Escape, and
	 * {@link cancelPlacement} fade the preview out.
	 *
	 * @example
	 * stage.armPlacement({
	 *   payload: 'tower',
	 *   repeat: true,
	 *   representative: entityRepresentative(createBox, { opacity: 0.45 }),
	 *   spawnOnClick: ({ valid, position }) => valid ? createBox({ position }) : false,
	 * });
	 */
	armPlacement(options: ArmPlacementOptions): PlacementSession {
		const generation = ++this.placementGeneration;
		this.pendingPlacement = options;
		this.wrappedStage?.pointerDelegate.arm(options);
		return {
			cancel: () => {
				if (this.placementGeneration !== generation) return;
				this.cancelPlacement();
			},
			setPayload: (payload: unknown) => {
				if (this.placementGeneration !== generation || !this.pendingPlacement) return;
				this.pendingPlacement.payload = payload;
				this.wrappedStage?.pointerDelegate.setPayload(payload);
			},
			setRepresentative: (representative: EntityRepresentative) => {
				if (this.placementGeneration !== generation || !this.pendingPlacement) return;
				this.pendingPlacement.representative = representative;
				this.wrappedStage?.pointerDelegate.setRepresentative(representative);
			},
		};
	}

	/** Fade out the armed representative and ignore further placement clicks. */
	cancelPlacement(): this {
		this.abandonPlacement();
		this.wrappedStage?.pointerDelegate.cancel();
		return this;
	}

	/**
	 * Drop the session the next load would re-arm.
	 * The pointer delegate calls this after a cancel or a one-shot commit.
	 * It does not touch the live preview — {@link cancelPlacement} does both.
	 * @internal
	 */
	abandonPlacement(): void {
		this.placementGeneration++;
		this.pendingPlacement = null;
	}

	// ─────────────────────────────────────────────────────────────────────────────
	// Camera management
	// ─────────────────────────────────────────────────────────────────────────────

	/**
	 * Add a camera to this stage.
	 * @param camera The ZylemCamera or CameraWrapper to add
	 * @param name Optional name for lookup
	 */
	addCamera(camera: ZylemCamera | CameraWrapper, name?: string): string | null {
		const zylemCam = camera instanceof CameraWrapper ? camera.cameraRef : camera;
		return this.wrappedStage?.addCamera(zylemCam, name) ?? null;
	}

	/**
	 * Remove a camera from this stage by name or reference.
	 */
	removeCamera(nameOrRef: string | ZylemCamera | CameraWrapper): boolean {
		if (nameOrRef instanceof CameraWrapper) {
			return this.wrappedStage?.removeCamera(nameOrRef.cameraRef) ?? false;
		}
		return this.wrappedStage?.removeCamera(nameOrRef) ?? false;
	}

	/**
	 * Set the active camera by name or reference.
	 */
	setActiveCamera(nameOrRef: string | ZylemCamera | CameraWrapper): boolean {
		if (nameOrRef instanceof CameraWrapper) {
			return this.wrappedStage?.setActiveCamera(nameOrRef.cameraRef) ?? false;
		}
		return this.wrappedStage?.setActiveCamera(nameOrRef) ?? false;
	}

	/**
	 * Get a camera by name from the camera manager.
	 */
	getCamera(name: string): ZylemCamera | null {
		return this.wrappedStage?.getCamera(name) ?? null;
	}

	// ─────────────────────────────────────────────────────────────────────────────
	// Events API
	// ─────────────────────────────────────────────────────────────────────────────

	/**
	 * Dispatch an event from the stage.
	 * Events are emitted both locally and to the global event bus.
	 */
	dispatch<K extends keyof StageEvents>(event: K, payload: StageEvents[K]): void {
		this.eventDelegate.dispatch(event, payload);
		(zylemEventBus as any).emit(event, payload);
	}

	/**
	 * Listen for events on this stage instance.
	 * @returns Unsubscribe function
	 */
	listen<K extends keyof StageEvents>(event: K, handler: (payload: StageEvents[K]) => void): () => void {
		return this.eventDelegate.listen(event, handler);
	}

	/**
	 * Clean up stage resources including event subscriptions.
	 */
	dispose(): void {
		this.beforeLoadReady?.cancel();
		this.beforeLoadReady = undefined;
		this.eventDelegate.dispose();
	}
}

/**
 * Create a stage with optional camera
 */
export function createStage(...options: StageOptions): Stage {
	const _options = getStageOptions(options);
	return new Stage([..._options] as StageOptions);
}
