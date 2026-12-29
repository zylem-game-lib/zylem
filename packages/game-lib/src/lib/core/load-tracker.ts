export type LoadState = 'ready' | 'pending' | 'failed';

/** Observe concurrent work without retaining the resources that started it. */
export class LoadTracker {
	private readonly loads = new WeakMap<object, { pending: number; failed: boolean }>();

	/** Begin a fresh generation. Late results still belong to the old one. */
	clear(owner: object): void {
		this.loads.delete(owner);
	}

	fail(owner: object): void {
		this.loads.set(owner, { pending: 0, failed: true });
	}

	begin(owner: object): (success: boolean) => void {
		const state = this.loads.get(owner) ?? { pending: 0, failed: false };
		this.loads.set(owner, state);
		state.pending++;
		return success => {
			state.pending--;
			if (!success) state.failed = true;
		};
	}

	track(owner: object, load: Promise<unknown>): void {
		const done = this.begin(owner);
		void load.then(() => done(true), () => done(false));
	}

	state(owner: object): LoadState {
		const state = this.loads.get(owner);
		return state?.failed ? 'failed' : state?.pending ? 'pending' : 'ready';
	}
}
