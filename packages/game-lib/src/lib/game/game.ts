import { ZylemGame, GameLoadingEvent } from './zylem-game';
import { DestroyFunction, SetupFunction, UpdateFunction } from '../core/base-node-life-cycle';
import type { IGame, StageLoadedEvent, StageNavigationOptions } from '../core/interfaces';
import { setPaused } from '../debug/debug-state';
import { BaseGlobals, GameInputConfig } from './game-interfaces';
import { convertNodes, GameOptions, gameStages, extractGlobalsFromOptions } from '../core/utility/nodes';
import {
	resolveGameConfig,
	type DeviceProfile,
	type ResolveGameConfigRuntime,
} from './game-config';
import { mergeInputConfigs } from '../input/input-presets';
import { createStage, Stage } from '../stage/stage';
import { StageManager, stageState } from '../stage/stage-manager';
import { StageFactory } from '../stage/stage-factory';
import { initGlobals, clearGlobalSubscriptions, resetGlobals, onGlobalChange as onGlobalChangeInternal, onGlobalChanges as onGlobalChangesInternal } from './game-state';
import { EventEmitterDelegate, zylemEventBus, type GameEvents } from '../events';
import type { Simulation } from '@zylem/behaviors/core';
import { MaterialBuilder } from '../graphics/material';
import { onStageFrameReady } from './stage-frame';
import { trackSetup } from '../core/setup-readiness';

export class Game<TGlobals extends BaseGlobals> implements IGame<TGlobals> {
	private wrappedGame: ZylemGame<TGlobals> | null = null;

	options: GameOptions<TGlobals>;

	// Lifecycle callback arrays
	private setupCallbacks: Array<SetupFunction<ZylemGame<TGlobals>, TGlobals>> = [];
	private updateCallbacks: Array<UpdateFunction<ZylemGame<TGlobals>, TGlobals>> = [];
	private destroyCallbacks: Array<DestroyFunction<ZylemGame<TGlobals>, TGlobals>> = [];
	private pendingLoadingCallbacks: Array<(event: GameLoadingEvent) => void> = [];
	private readonly stageLoadedCallbacks = new Set<(event: StageLoadedEvent) => void>();

	// Game-scoped global change subscriptions
	private globalChangeCallbacks: Array<{ path: string; callback: (value: unknown, stage: Stage | null) => void }> = [];
	private globalChangesCallbacks: Array<{ paths: string[]; callback: (values: unknown[], stage: Stage | null) => void }> = [];
	private activeGlobalSubscriptions: Array<() => void> = [];

	// Event delegate for dispatch/listen API
	private eventDelegate = new EventEmitterDelegate<GameEvents>();

	/** Pending global input config set before the game starts. */
	private pendingInputConfig: GameInputConfig | null = null;
	private displayRuntime: ResolveGameConfigRuntime = {};

	refErrorMessage = 'lost reference to game';

	constructor(options: GameOptions<TGlobals>) {
		this.options = options;
		const stages = gameStages(options);
		const ids = new Set<string>();
		for (const stage of stages) {
			const id = stage.uuid.toLowerCase();
			if (ids.has(id)) throw new Error(`Duplicate stage UUID: ${stage.uuid}`);
			ids.add(id);
		}
		if (!stages.length) {
			this.options.push(createStage());
		}
		// Initialize globals immediately so onGlobalChange subscriptions work
		const globals = extractGlobalsFromOptions(options);
		if (globals) {
			initGlobals(globals as Record<string, unknown>);
		}
	}

	// Fluent API for adding lifecycle callbacks
	onSetup(...callbacks: Array<SetupFunction<ZylemGame<TGlobals>, TGlobals>>): this {
		this.setupCallbacks.push(...callbacks);
		return this;
	}

	onUpdate(...callbacks: Array<UpdateFunction<ZylemGame<TGlobals>, TGlobals>>): this {
		this.updateCallbacks.push(...callbacks);
		return this;
	}

	onDestroy(...callbacks: Array<DestroyFunction<ZylemGame<TGlobals>, TGlobals>>): this {
		this.destroyCallbacks.push(...callbacks);
		return this;
	}

	/**
	 * Set composable input configuration as global defaults for the entire game.
	 * Multiple configs are deep-merged (later configs win on key conflicts).
	 * Per-stage overrides (via stage.setInputConfiguration) are merged on top.
	 * Can be called before or after start().
	 * @example game.setInputConfiguration(useArrowsForAxes('p1'), useWASDForDirections('p2'));
	 */
	setInputConfiguration(...configs: GameInputConfig[]): this {
		const merged = mergeInputConfigs(...configs);
		this.pendingInputConfig = merged;
		if (this.wrappedGame) {
			this.wrappedGame.setGlobalInputConfig(merged);
		}
		return this;
	}

	async start(): Promise<this> {
		// Re-initialize globals for this game
		resetGlobals();
		const globals = extractGlobalsFromOptions(this.options);
		if (globals) {
			initGlobals(globals as Record<string, unknown>);
		}
		
		const game = await this.load();
		this.wrappedGame = game;
		this.setOverrides();
		this.registerGlobalSubscriptions();
		game.start();
		return this;
	}

	setDisplayRuntime(runtime: Partial<ResolveGameConfigRuntime>): this {
		this.displayRuntime = {
			...this.displayRuntime,
			...runtime,
		};
		if (this.wrappedGame) {
			this.wrappedGame.setDisplayRuntime(this.displayRuntime);
		}
		return this;
	}

	setDeviceProfile(profile: DeviceProfile): this {
		return this.setDisplayRuntime({ deviceProfile: profile });
	}

	setViewportSize(width: number, height: number): this {
		return this.setDisplayRuntime({
			viewportSize: { width, height },
		});
	}

	private async load(): Promise<ZylemGame<TGlobals>> {
		const options = await convertNodes<TGlobals>(this.options);
		const resolved = resolveGameConfig(options as any, this.displayRuntime);

		// Merge any pending input configuration set via setInputConfiguration() before start
		if (this.pendingInputConfig) {
			resolved.input = mergeInputConfigs(resolved.input ?? {}, this.pendingInputConfig);
		}

		const game = new ZylemGame<TGlobals>({
			...options as any,
			...resolved as any,
		} as any, this, this.displayRuntime);
		
		// Apply pending loading callbacks BEFORE loadStage so events are captured
		for (const callback of this.pendingLoadingCallbacks) {
			game.onLoading(callback);
		}
		
		await game.loadStage(options.stages[0]);
		return game;
	}

	private setOverrides() {
		if (!this.wrappedGame) {
			console.error(this.refErrorMessage);
			return;
		}
		// Pass callback arrays to wrapped game
		this.wrappedGame.customSetup = (params) => {
			this.setupCallbacks.forEach(cb => trackSetup(params.me, cb(params)));
		};
		this.wrappedGame.customStageLoaded = (event) => {
			for (const callback of [...this.stageLoadedCallbacks]) {
				if (!this.stageLoadedCallbacks.has(callback)) continue;
				try { callback(event); }
				catch (error) { console.error('Stage loaded handler failed', error); }
			}
		};
		this.wrappedGame.customUpdate = (params) => {
			this.updateCallbacks.forEach(cb => cb(params));
		};
		this.wrappedGame.customDestroy = (params) => {
			this.destroyCallbacks.forEach(cb => cb(params));
		};
	}

	/**
	 * Subscribe to changes on a global value. Subscriptions are registered
	 * when the game starts and cleaned up when disposed.
	 * The callback receives the value and the current stage.
	 * @example game.onGlobalChange('score', (val, stage) => console.log(val));
	 */
	onGlobalChange<T = unknown>(path: string, callback: (value: T, stage: Stage | null) => void): this {
		this.globalChangeCallbacks.push({ path, callback: callback as (value: unknown, stage: Stage | null) => void });
		return this;
	}

	/**
	 * Subscribe to changes on multiple global paths. Subscriptions are registered
	 * when the game starts and cleaned up when disposed.
	 * The callback receives the values and the current stage.
	 * @example game.onGlobalChanges(['score', 'lives'], ([score, lives], stage) => console.log(score, lives));
	 */
	onGlobalChanges<T extends unknown[] = unknown[]>(paths: string[], callback: (values: T, stage: Stage | null) => void): this {
		this.globalChangesCallbacks.push({ paths, callback: callback as (values: unknown[], stage: Stage | null) => void });
		return this;
	}

	/**
	 * Register all stored global change callbacks.
	 * Called internally during start().
	 */
	private registerGlobalSubscriptions() {
		for (const { path, callback } of this.globalChangeCallbacks) {
			const unsub = onGlobalChangeInternal(path, (value) => {
				callback(value, this.getCurrentStage());
			});
			this.activeGlobalSubscriptions.push(unsub);
		}
		for (const { paths, callback } of this.globalChangesCallbacks) {
			const unsub = onGlobalChangesInternal(paths, (values) => {
				callback(values, this.getCurrentStage());
			});
			this.activeGlobalSubscriptions.push(unsub);
		}
	}

	/**
	 * Get the current stage wrapper.
	 */
	getCurrentStage(): Stage | null {
		return this.wrappedGame?.currentStage() ?? null;
	}

	/**
	 * Experimental escape hatches. APIs here are unstable and may change or be
	 * removed without a major version bump.
	 */
	readonly experimental = {
		/**
		 * Read the current stage's next fully loaded viewport frame before it is
		 * presented. Copy the pixels synchronously. Returns a cancellation function.
		 */
		onStageFrameReady: (
			callback: (canvas: HTMLCanvasElement) => void,
			options?: { signal?: AbortSignal },
		): (() => void) => onStageFrameReady(this.wrappedGame, callback, options?.signal),

		/**
		 * The `@zylem/behaviors` {@link Simulation} backing the current stage's
		 * physics world, or `null` before a stage is loaded. Intended for debug
		 * tooling and the editor; games should not need it.
		 */
		getRuntime: (): Simulation | null => {
			const stage = this.getCurrentStage();
			return stage?.wrappedStage?.world?.simulation ?? null;
		},
	};

	async pause() {
		setPaused(true);
	}

	async resume() {
		setPaused(false);
		if (this.wrappedGame) {
			this.wrappedGame.previousTimeStamp = 0;
			this.wrappedGame.timer.reset();
		}
	}

	/**
	 * Execute a single frame update.
	 * Useful for testing or manual frame stepping.
	 * @param deltaTime Optional delta time in seconds (defaults to 1/60)
	 */
	step(deltaTime: number = 1/60): void {
		if (!this.wrappedGame) {
			console.error(this.refErrorMessage);
			return;
		}
		this.wrappedGame.step(deltaTime);
	}

	/**
	 * Reload the first stage. Pass `{ transition }` to blend from the current
	 * stage instead of cutting.
	 * @example game.reset({ transition: { duration: 1 } });
	 */
	async reset(options?: StageNavigationOptions) {
		if (!this.wrappedGame) {
			console.error(this.refErrorMessage);
			return;
		}
		if (this.wrappedGame.isLoading()) {
			return;
		}
		await this.wrappedGame.loadStage(this.wrappedGame.stages[0], 0, options?.transition);
	}

	/**
	 * Go to the previous stage in the stage array. Pass `{ transition }` to
	 * blend from the current stage instead of cutting.
	 */
	async previousStage(options?: StageNavigationOptions) {
		if (!this.wrappedGame) {
			console.error(this.refErrorMessage);
			return;
		}
		if (this.wrappedGame.isLoading()) {
			return;
		}
		const currentStageId = this.wrappedGame.currentStageId;
		const currentIndex = this.wrappedGame.stages.findIndex((s) => s.wrappedStage?.uuid === currentStageId);
		const previousStage = this.wrappedGame.stages[currentIndex - 1];
		if (!previousStage) {
			console.error('previous stage called on first stage');
			return;
		}
		await this.wrappedGame.loadStage(previousStage, currentIndex - 1, options?.transition);
	}

	async loadStageFromId(stageId: string) {
		if (!this.wrappedGame) {
			console.error(this.refErrorMessage);
			return;
		}
		try {
			const blueprint = await StageManager.loadStageData(stageId);
			const stage = await StageFactory.createFromBlueprint(blueprint);
			await this.wrappedGame.loadStage(stage);
			
			// Update StageManager state
			stageState.current = blueprint;
		} catch (e) {
			console.error(`Failed to load stage ${stageId}`, e);
		}
	}

	/**
	 * Go to the next stage. Pass `{ transition }` to blend from the current
	 * stage instead of cutting.
	 * @example
	 * game.nextStage({
	 *   transition: { duration: 1.2, shader: createStageTransition({ pattern: 'noise' }) },
	 * });
	 */
	async nextStage(options?: StageNavigationOptions) {
		if (!this.wrappedGame) {
			console.error(this.refErrorMessage);
			return;
		}
		if (this.wrappedGame.isLoading()) {
			return;
		}
		
		// Try to use StageManager first if we have a next stage in state
		if (stageState.next) {
			console.log('next stage called');
			const nextId = stageState.next.id;
			await StageManager.transitionForward(nextId);
			// After transition, current is the new stage
			if (stageState.current) {
				const stage = await StageFactory.createFromBlueprint(stageState.current);
				await this.wrappedGame?.loadStage(stage, 0, options?.transition);
				return;
			}
		}

		// Fallback to legacy array-based navigation
		const currentStageId = this.wrappedGame.currentStageId;
		const currentIndex = this.wrappedGame.stages.findIndex((s) => s.wrappedStage?.uuid === currentStageId);
		const nextStage = this.wrappedGame.stages[currentIndex + 1];
		if (!nextStage) {
			console.error('next stage called on last stage');
			return;
		}
		await this.wrappedGame.loadStage(nextStage, currentIndex + 1, options?.transition);
	}

	/** Navigate to a registered stage or its zero-based index. Resolves after a covered transition reopens. */
	async goToStage(target?: Stage | number, options?: StageNavigationOptions): Promise<void> {
		const runtime = this.wrappedGame;
		if (!runtime || target === undefined || runtime.isLoading()) return;
		const index = typeof target === 'number' ? target : runtime.stages.indexOf(target);
		const stage = runtime.stages[index];
		if (!stage) throw new RangeError('The destination is not a stage in this game.');
		await runtime.loadStage(stage, index, options?.transition);
	}

	/** Whether a display cover or shader blend is active. */
	isTransitioning(): boolean {
		return this.wrappedGame?.isTransitioning() ?? false;
	}

	async end() { }

	dispose() {
		// Clear event delegate subscriptions
		this.eventDelegate.dispose();
		this.stageLoadedCallbacks.clear();

		// Clear game-specific subscriptions
		for (const unsub of this.activeGlobalSubscriptions) {
			unsub();
		}
		this.activeGlobalSubscriptions = [];
		
		if (this.wrappedGame) {
			this.wrappedGame.dispose();
			this.wrappedGame = null;
		}
		// Clear all remaining global subscriptions and reset globals
		clearGlobalSubscriptions();
		resetGlobals();
		MaterialBuilder.clearSharedMaterialCache();
	}

	// ─────────────────────────────────────────────────────────────────────────────
	// Events API
	// ─────────────────────────────────────────────────────────────────────────────

	/**
	 * Dispatch an event from the game.
	 * Events are emitted both locally and to the global event bus.
	 */
	dispatch<K extends keyof GameEvents>(event: K, payload: GameEvents[K]): void {
		this.eventDelegate.dispatch(event, payload);
		// Emit to global bus for cross-package communication
		(zylemEventBus as any).emit(event, payload);
	}

	/**
	 * Listen for events on this game instance.
	 * @returns Unsubscribe function
	 */
	listen<K extends keyof GameEvents>(event: K, handler: (payload: GameEvents[K]) => void): () => void {
		return this.eventDelegate.listen(event, handler);
	}

	/**
	 * Listen for each successful stage activation, including resets. Subscribe
	 * before start() to receive the initial stage. Does not replay past loads.
	 * Use experimental.onStageFrameReady for a fully rendered frame.
	 * @returns A function that stops this subscription.
	 */
	onStageLoaded(callback: (event: StageLoadedEvent) => void): () => void {
		this.stageLoadedCallbacks.add(callback);
		return () => { this.stageLoadedCallbacks.delete(callback); };
	}

	/**
	 * Subscribe to loading events from the game.
	 * Events include stage context (stageName, stageIndex).
	 * @param callback Invoked for each loading event
	 * @returns Unsubscribe function
	 */
	onLoading(callback: (event: GameLoadingEvent) => void): () => void {
		if (this.wrappedGame) {
			return this.wrappedGame.onLoading(callback);
		}
		// Store callback to be applied when game is created
		this.pendingLoadingCallbacks.push(callback);
		return () => {
			this.pendingLoadingCallbacks = this.pendingLoadingCallbacks.filter(c => c !== callback);
			if (this.wrappedGame) {
				// If already started, also unsubscribe from wrapped game
				// Note: this won't perfectly track existing subscriptions, but prevents future calls
			}
		};
	}
}

/**
 * create a new game
 * @param options GameOptions - Array of IGameOptions, Stage, GameEntity, or BaseNode objects
 * @param options.id Game name string (when using IGameOptions)
 * @param options.globals Game globals object (when using IGameOptions)
 * @param options.stages Array of stage objects (when using IGameOptions)
 * @returns Game
 */
export function createGame<TGlobals extends BaseGlobals>(...options: GameOptions<TGlobals>): Game<TGlobals> {
	return new Game<TGlobals>(options);
}
