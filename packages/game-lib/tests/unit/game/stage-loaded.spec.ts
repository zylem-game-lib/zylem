import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebGPURenderer } from 'three/webgpu';
import { createGame, createStage, type Game, type StageLoadedEvent } from '@zylem/game-lib/core';

describe('game.onStageLoaded', () => {
	let game: Game<any>;
	let container: HTMLDivElement;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.append(container);
		vi.spyOn(WebGPURenderer.prototype, 'init').mockResolvedValue(undefined);
		vi.spyOn(WebGPURenderer.prototype, 'hasFeature').mockReturnValue(false);
		vi.spyOn(WebGPURenderer.prototype, 'setAnimationLoop').mockResolvedValue(undefined);
		vi.spyOn(WebGPURenderer.prototype, 'clear').mockImplementation(() => {});
	});

	afterEach(() => {
		game?.dispose();
		container.remove();
		vi.restoreAllMocks();
	});

	it('reports each activation once with the current stage, runtime identity and registered index', async () => {
		const harbor = createStage({ name: 'Harbor' });
		const title = createStage({ name: 'Title' });
		const sky = createStage({ name: 'Sky' });
		game = createGame({ container }, title, harbor, sky);
		const events: StageLoadedEvent[] = [];
		const current: boolean[] = [];
		game.onStageLoaded(event => {
			events.push(event);
			current.push(game.getCurrentStage() === event.stage && event.stage.wrappedStage?.uuid === event.stageId);
		});
		await game.start();
		await game.nextStage();
		await game.previousStage();
		await game.goToStage(sky);
		await game.reset();
		await game.reset();
		expect(events.map(event => event.stageIndex)).toEqual([0, 1, 0, 2, 0, 0]);
		expect(events.map(event => event.stage.name)).toEqual(['Title', 'Harbor', 'Title', 'Sky', 'Title', 'Title']);
		expect(new Set(events.map(event => event.stageId)).size).toBe(events.length);
		expect(current.every(Boolean)).toBe(true);
	});

	it('starts after setup and supports early unsubscribe, late subscriptions and cleanup', async () => {
		const order: string[] = [];
		const stage = createStage().onSetup(() => { order.push('stage'); });
		game = createGame({ container }, stage).onSetup(() => { order.push('game'); });
		const removed = vi.fn();
		game.onStageLoaded(removed)();
		const unsubscribe = game.onStageLoaded(() => order.push('loaded'));
		await game.start();
		expect(order).toEqual(['stage', 'game', 'loaded']);
		unsubscribe();
		unsubscribe();
		const later = vi.fn();
		game.onStageLoaded(later);
		expect(later).not.toHaveBeenCalled();
		await game.reset();
		expect(later).toHaveBeenCalledOnce();
		expect(order).toEqual(['stage', 'game', 'loaded', 'stage']);
		expect(removed).not.toHaveBeenCalled();
		game.dispose();
		await game.start();
		expect(later).toHaveBeenCalledOnce();
	});

	it('only announces a covered destination after it succeeds, before onComplete', async () => {
		const title = createStage();
		const course = createStage();
		game = createGame({ container }, title, course);
		await game.start();
		const results: string[] = [];
		game.onStageLoaded(() => results.push(game.isTransitioning() ? 'covered' : 'loaded'));
		await game.nextStage({ transition: {
			duration: 0.01, cover: {}, onComplete: () => results.push('complete'),
		} });
		expect(results).toEqual(['loaded', 'complete']);
	});

	it('uses the actual registration order for direct runtime loads, including unlisted stages', async () => {
		const harbor = createStage();
		const unlisted = createStage();
		let load!: (stage: typeof harbor) => Promise<void>;
		game = createGame({ container }, createStage(), harbor).onSetup(({ me }) => {
			load = stage => me.loadStage(stage);
		});
		await game.start();
		const indices: number[] = [];
		game.onStageLoaded(({ stageIndex }) => indices.push(stageIndex));
		await load(harbor);
		await load(unlisted);
		expect(indices).toEqual([1, -1]);
	});

	it('does not announce an initial stage that fails during setup', async () => {
		const broken = createStage().onSetup(() => { throw new Error('setup failed'); });
		game = createGame({ container }, broken);
		const loaded = vi.fn();
		game.onStageLoaded(loaded);
		await expect(game.start()).rejects.toThrow('setup failed');
		expect(loaded).not.toHaveBeenCalled();
	});

	it('keeps the previous selection when a covered load fails or rolls back', async () => {
		const title = createStage();
		const broken = createStage().onSetup(() => { throw new Error('setup failed'); });
		game = createGame({ container }, title, broken);
		await game.start();
		const loaded = vi.fn();
		game.onStageLoaded(loaded);
		await expect(game.nextStage({ transition: {
			duration: 0.01, cover: { prepare() { throw new Error('preload failed'); } },
		} })).rejects.toThrow('preload failed');
		await expect(game.nextStage({ transition: { duration: 0.01, cover: {} } })).rejects.toThrow('setup failed');
		expect(game.getCurrentStage()).toBe(title);
		expect(loaded).not.toHaveBeenCalled();
	});

	it('suppresses canceled navigation when disposed during preload', async () => {
		game = createGame({ container }, createStage(), createStage());
		await game.start();
		const loaded = vi.fn();
		game.onStageLoaded(loaded);
		const preparing = Promise.withResolvers<void>();
		const load = game.nextStage({ transition: {
			duration: 0.01, cover: { prepare(signal) {
				preparing.resolve();
				return new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()));
			} },
		} });
		await preparing.promise;
		game.dispose();
		await load;
		expect(loaded).not.toHaveBeenCalled();
	});

	it('does not let a listener exception prevent startup or later listeners', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		game = createGame({ container }, createStage());
		const loaded = vi.fn();
		game.onStageLoaded(() => { throw new Error('broken handler'); });
		game.onStageLoaded(loaded);
		await game.start();
		expect(error).toHaveBeenCalled();
		expect(loaded).toHaveBeenCalledOnce();
	});
});
