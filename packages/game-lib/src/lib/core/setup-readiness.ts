import { LoadTracker } from './load-tracker';

// Setup stays synchronous for gameplay. A preview can still observe work
// returned by async handlers, including handlers that run before it subscribes.
export const setupLoads = new LoadTracker();

export function trackSetup(owner: object, result: unknown): void {
	if (!result || typeof (result as PromiseLike<unknown>).then !== 'function') return;
	const load = Promise.resolve(result);
	setupLoads.track(owner, load);
	void load.catch(error => console.error('Async setup failed', error));
}
