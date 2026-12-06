/** Stable identity while a stage has no level to wait for. */
export const EMPTY_LEVEL_READY = Promise.resolve();

/** Settles a particular play request even when its asset or factory is still pending. */
export class LevelReadiness {
	readonly promise: Promise<void>;
	resolve!: (value?: void | PromiseLike<void>) => void;
	reject!: (reason: unknown) => void;

	constructor() {
		this.promise = new Promise<void>((resolve, reject) => {
			this.resolve = resolve;
			this.reject = reject;
		});
		// playLevel is fluent and observing its readiness is optional.
		void this.promise.catch(() => {});
	}

	cancel(): void {
		this.reject(new DOMException('Level playback was superseded or closed', 'AbortError'));
	}
}
