import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Texture, TextureLoader } from 'three';
import { createActor, createBox, createSprite } from '@zylem/game-lib/entity';
import { RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { createGame, createStage, type Game } from '@zylem/game-lib/core';

describe('game.experimental.onStageFrameReady', () => {
	let game: Game<any>;
	let draw: (time: number) => void;
	let canvas: HTMLCanvasElement;
	let container: HTMLDivElement;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.append(container);
		// Drive Three's display loop ourselves. Physics, setup, cameras and level loading are real.
		vi.spyOn(WebGPURenderer.prototype, 'init').mockResolvedValue(undefined);
		vi.spyOn(WebGPURenderer.prototype, 'hasFeature').mockReturnValue(false);
		vi.spyOn(WebGPURenderer.prototype, 'setAnimationLoop').mockImplementation(async function (callback) {
			if (callback) draw = callback;
			canvas = this.domElement;
		});
		vi.spyOn(WebGPURenderer.prototype, 'clear').mockImplementation(() => {});
		vi.spyOn(RenderPipeline.prototype, 'render').mockImplementation(() => {
			canvas.dataset.rendered = 'yes';
		});
	});

	afterEach(() => {
		game?.dispose();
		container.remove();
		vi.restoreAllMocks();
	});

	it('offers the painted game canvas exactly once, synchronously after a viewport frame', async () => {
		game = createGame({ container }, createStage());
		await game.start();
		const frames: (string | undefined)[] = [];
		game.experimental.onStageFrameReady(source => frames.push(source.dataset.rendered));
		await Promise.resolve();
		expect(frames).toEqual([]);
		draw(0);
		expect(frames).toEqual(['yes']);
		draw(16);
		expect(frames).toEqual(['yes']);
	});

	it.each(['game', 'stage', 'entity', 'loaded'])('waits for async %s callbacks without blocking startup', async kind => {
		const setup = Promise.withResolvers<void>();
		const box = createBox({});
		if (kind === 'entity') box.onSetup(() => setup.promise);
		if (kind === 'loaded') box.onLoaded(() => setup.promise);
		const stage = createStage(box);
		if (kind === 'stage') stage.onSetup(() => setup.promise);
		game = createGame({ container }, stage);
		if (kind === 'game') game.onSetup(() => setup.promise);
		await game.start();
		const receive = vi.fn();
		game.experimental.onStageFrameReady(receive);
		await Promise.resolve();
		draw(0);
		expect(receive).not.toHaveBeenCalled();
		setup.resolve();
		await Promise.resolve();
		draw(16);
		expect(receive).toHaveBeenCalledWith(canvas);
	});

	it('waits for factories enqueued after startup and for their spawned entities', async () => {
		const stage = createStage();
		game = createGame({ container }, stage);
		await game.start();
		const factory = Promise.withResolvers<ReturnType<typeof createBox>>();
		stage.add(() => factory.promise);
		const receive = vi.fn();
		game.experimental.onStageFrameReady(receive);
		await Promise.resolve();
		draw(0);
		expect(receive).not.toHaveBeenCalled();
		const setup = Promise.withResolvers<void>();
		factory.resolve(createBox({}).onSetup(() => setup.promise));
		await new Promise(resolve => setTimeout(resolve, 0));
		draw(16);
		expect(receive).not.toHaveBeenCalled();
		setup.resolve();
		await Promise.resolve();
		draw(32);
		expect(receive).toHaveBeenCalledWith(canvas);
	});

	it('follows the live level if it changes between requesting and drawing a frame', async () => {
		const stage = createStage();
		game = createGame({ container }, stage);
		await game.start();
		const receive = vi.fn();
		game.experimental.onStageFrameReady(receive);
		await Promise.resolve();
		stage.playLevel({ version: 2, solids: [], entities: [], doodads: [] });
		draw(0);
		expect(receive).not.toHaveBeenCalled();
		await stage.whenLevelReady();
		draw(16);
		expect(receive).toHaveBeenCalledWith(canvas);
	});

	it('waits for deferred model data even when the actor has spawned', async () => {
		const model = Promise.withResolvers<Response>();
		const original = globalThis.fetch;
		vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) =>
			url === 'delayed.gltf' ? model.promise : original(url, init));
		const actor = createActor({ models: ['delayed.gltf'] });
		const loaded = Promise.withResolvers<void>();
		actor.onLoaded(() => loaded.resolve());
		game = createGame({ container }, createStage(actor));
		await game.start();
		const receive = vi.fn();
		game.experimental.onStageFrameReady(receive);
		await Promise.resolve();
		draw(0);
		expect(receive).not.toHaveBeenCalled();
		model.resolve(new Response(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] })));
		await loaded.promise;
		draw(16);
		expect(receive).toHaveBeenCalledWith(canvas);
	});

	it('waits for sprite image data and the next frame displaying it', async () => {
		let finish!: () => void;
		vi.spyOn(TextureLoader.prototype, 'load').mockImplementation((_url, onLoad) => {
			const texture = new Texture();
			finish = () => onLoad?.(texture);
			return texture;
		});
		const sprite = createSprite({ images: [{ name: 'bird', file: 'bird.png' }] });
		game = createGame({ container }, createStage(sprite));
		await game.start();
		const receive = vi.fn();
		game.experimental.onStageFrameReady(receive);
		await Promise.resolve();
		draw(0);
		expect(receive).not.toHaveBeenCalled();
		finish();
		await Promise.resolve();
		expect(receive).not.toHaveBeenCalled();
		draw(16);
		expect(receive).toHaveBeenCalledWith(canvas);
	});

	it('discards cancelled requests and requests for a previous load of the same stage', async () => {
		game = createGame({ container }, createStage());
		await game.start();
		const stale = vi.fn();
		game.experimental.onStageFrameReady(stale);
		await game.reset();
		const controller = new AbortController();
		game.experimental.onStageFrameReady(stale, { signal: controller.signal });
		controller.abort();
		game.experimental.onStageFrameReady(stale, { signal: controller.signal });
		game.experimental.onStageFrameReady(() => stale())();
		await Promise.resolve();
		draw(0);
		expect(stale).not.toHaveBeenCalled();
	});

	it('skips a partially loaded stage when an initial entity factory failed', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		game = createGame({ container }, createStage(async () => { throw new Error('missing model'); }));
		await game.start();
		const receive = vi.fn();
		game.experimental.onStageFrameReady(receive);
		await Promise.resolve();
		draw(0);
		expect(receive).not.toHaveBeenCalled();
	});

	it('skips blended frames until the next stage is fully visible', async () => {
		vi.spyOn(WebGPURenderer.prototype, 'render').mockImplementation(() => {});
		game = createGame({ container }, createStage(), createStage());
		await game.start();
		await game.goToStage(1, { transition: { duration: 0.01 } });
		const receive = vi.fn();
		game.experimental.onStageFrameReady(receive);
		await Promise.resolve();
		draw(0);
		expect(receive).not.toHaveBeenCalled();
		draw(16);
		expect(receive).toHaveBeenCalledWith(canvas);
	});

	it('never captures an incomplete stage if a factory queued mid-load has not spawned', async () => {
		const stage = createStage();
		const childReady = Promise.withResolvers<void>();
		stage.add(createBox({}).onSetup(() => {
			stage.add(async () => createBox({}).onSetup(() => childReady.promise));
		}));
		game = createGame({ container }, stage);
		await game.start();
		const receive = vi.fn();
		game.experimental.onStageFrameReady(receive);
		await Promise.resolve();
		draw(0);
		expect(receive).not.toHaveBeenCalled();
		childReady.resolve();
	});
});
