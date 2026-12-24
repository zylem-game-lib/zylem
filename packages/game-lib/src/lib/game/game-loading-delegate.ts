import { LoadingEvent } from '../core/interfaces';
import { zylemEventBus, type GameLoadingPayload } from '../events';

/**
 * Game-level loading event that includes stage context.
 */
export interface GameLoadingEvent {
	type: 'start' | 'progress' | 'complete';
	stageUuid?: string;
	stageName?: string;
	stageIndex?: number;
	message: string;
	progress: number;
	current?: number;
	total?: number;
}

/**
 * Delegate for managing game-level loading events.
 * Aggregates loading events from stages and includes stage context.
 * Emits to zylemEventBus for cross-application communication.
 */
export class GameLoadingDelegate {
	private loadingHandlers: Array<(event: GameLoadingEvent) => void> = [];
	private stageLoadingUnsubscribes: (() => void)[] = [];

	/**
	 * Subscribe to loading events from the game.
	 * Events include stage context (stageName, stageIndex).
	 * 
	 * @param callback Invoked for each loading event
	 * @returns Unsubscribe function
	 */
	onLoading(callback: (event: GameLoadingEvent) => void): () => void {
		this.loadingHandlers.push(callback);
		return () => {
			this.loadingHandlers = this.loadingHandlers.filter((h) => h !== callback);
		};
	}

	/**
	 * Emit a loading event to all subscribers and to zylemEventBus.
	 */
	emit(event: GameLoadingEvent): void {
		// Dispatch to direct subscribers
		for (const handler of this.loadingHandlers) {
			try {
				handler(event);
			} catch (e) {
				console.error('Game loading handler failed', e);
			}
		}
		
		// Emit to zylemEventBus for cross-package communication
		const eventName = `loading:${event.type}` as 'loading:start' | 'loading:progress' | 'loading:complete';
		(zylemEventBus as any).emit(eventName, event as GameLoadingPayload);
	}

	/**
	 * Wire up a stage's loading events to this delegate.
	 * 
	 * @param stage The stage to wire up
	 * @param stageIndex The index of the stage
	 */
	wireStageLoading(stage: { uuid?: string; name?: string; onLoading: (cb: (event: LoadingEvent) => void) => (() => void) | void }, stageIndex: number): void {
		this.unwireAllStages();
		const unsub = stage.onLoading((event: LoadingEvent) => {
			this.emit({
				type: event.type,
				message: event.message ?? '',
				progress: event.progress ?? 0,
				current: event.current,
				total: event.total,
				stageUuid: stage.uuid ?? event.stageUuid,
				stageName: stage.name ?? event.stageName ?? `Stage ${stageIndex + 1}`,
				stageIndex,
			});
		});
		if (typeof unsub === 'function') {
			this.stageLoadingUnsubscribes.push(unsub);
		}
	}

	/**
	 * Unsubscribe from all stage loading events.
	 */
	unwireAllStages(): void {
		for (const unsub of this.stageLoadingUnsubscribes) {
			try {
				unsub();
			} catch { /* noop */ }
		}
		this.stageLoadingUnsubscribes = [];
	}

	/**
	 * Clean up all handlers.
	 */
	dispose(): void {
		this.unwireAllStages();
		this.loadingHandlers = [];
	}
}
