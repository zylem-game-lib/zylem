import type { ZylemStage } from '../stage/zylem-stage';
import type { ZylemGame } from './zylem-game';
import { setupLoads } from '../core/setup-readiness';
import type { LoadState } from '../core/load-tracker';
import { GameEntity } from '../entities/entity';
import { stageVisualState } from '../graphics/visual-readiness';

interface Request {
	callback: (canvas: HTMLCanvasElement) => void;
	cancel: () => void;
}
const requests = new WeakMap<ZylemStage, { game: ZylemGame<any>; callbacks: Set<Request> }>();

// Each play or editor sync has its own promise. Re-read it at render time so a
// superseded level cannot release a request for its replacement.
const levels = new WeakMap<Promise<void>, LoadState>();
function levelState(stage: ZylemStage): LoadState {
	const level = stage.whenLevelReady();
	const known = levels.get(level);
	if (known) return known;
	levels.set(level, 'pending');
	void level.then(() => levels.set(level, 'ready'), () => levels.set(level, 'failed'));
	return 'pending';
}

export function onStageFrameReady(
	game: ZylemGame<any> | null,
	callback: (canvas: HTMLCanvasElement) => void,
	signal?: AbortSignal,
): () => void {
	if (!game || signal?.aborted) return () => {};
	const stage = game.currentStage()?.wrappedStage;
	if (!stage) return () => {};
	const waiting = requests.get(stage) ?? { game, callbacks: new Set<Request>() };
	levelState(stage);
	requests.set(stage, waiting);
	const request: Request = {
		callback,
		cancel() {
			signal?.removeEventListener('abort', request.cancel);
			if (waiting.callbacks.delete(request) && !waiting.callbacks.size) requests.delete(stage);
		},
	};
	waiting.callbacks.add(request);
	signal?.addEventListener('abort', request.cancel);
	return request.cancel;
}

export function cancelStageFrames(stage: ZylemStage): void {
	requests.get(stage)?.callbacks.forEach(request => request.cancel());
}

function frameState(stage: ZylemStage, game: ZylemGame<any>): LoadState {
	if (game.currentStage()?.wrappedStage !== stage) return 'failed';
	if (!stage.hasSetup || game.isLoading() || game.isTransitioning()) return 'pending';
	const level = levelState(stage);
	if (level !== 'ready') return level;
	for (const owner of [game, stage, stage.entityDelegate]) {
		const setup = setupLoads.state(owner);
		if (setup !== 'ready') return setup;
	}
	for (const node of stage.entityDelegate.childrenMap.values()) {
		const setup = setupLoads.state(node);
		if (setup !== 'ready') return setup;
		if (node instanceof GameEntity) {
			const model = node.getLoadState();
			if (model !== 'ready') return model;
		}
	}
	return stageVisualState(stage);
}

export function stageFrameRendered(stage: ZylemStage): void {
	const waiting = requests.get(stage);
	if (!waiting || !stage.rendererManager) return;
	const state = frameState(stage, waiting.game);
	if (state === 'pending') return;
	if (state === 'failed') return cancelStageFrames(stage);
	const canvas = stage.rendererManager.getDomElement();
	for (const request of [...waiting.callbacks]) {
		if (!waiting.callbacks.has(request)) continue;
		request.cancel();
		try { request.callback(canvas); }
		catch (error) { console.error('Stage frame callback failed', error); }
	}
}
