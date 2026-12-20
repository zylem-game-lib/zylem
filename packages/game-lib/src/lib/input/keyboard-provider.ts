import { InputProvider, AnalogState, ButtonState, InputGamepad } from './input';
import {
	accumulateAnalogState,
	accumulateButtonState,
	compileMapping,
	createInputGamepadState,
	PropertyPath,
	resetInputGamepadState,
} from './input-state';

type AxisProperty = keyof InputGamepad['axes'];

interface CompiledKeyEntry {
	key: string;
	paths: PropertyPath[];
}

interface CustomAxisEntry {
	property: AxisProperty;
	state: AnalogState;
	value: number;
}

export class KeyboardProvider implements InputProvider {
	private keyStates = new Map<string, boolean>();
	private keyButtonStates = new Map<string, ButtonState>();
	private readonly compiledEntries: CompiledKeyEntry[] = [];
	private readonly customAxes: CustomAxisEntry[] = [];
	private readonly customAxisIndex = new Map<string, number>();
	private readonly output: InputGamepad = createInputGamepadState(1);
	private includeDefaultBase: boolean = true;

	private onKeyDown = ({ key }: KeyboardEvent) => this.keyStates.set(key, true);
	private onKeyUp = ({ key }: KeyboardEvent) => {
		this.keyStates.set(key, false);
		if (key.length === 1) {
			const lower = key.toLowerCase();
			const upper = key.toUpperCase();
			if (lower !== key && this.keyStates.has(lower)) this.keyStates.set(lower, false);
			if (upper !== key && this.keyStates.has(upper)) this.keyStates.set(upper, false);
		}
	};
	private clearHeldKeys = () => {
		this.keyStates.clear();
	};
	private onVisibilityChange = () => {
		if (typeof document !== 'undefined' && document.hidden) {
			this.clearHeldKeys();
		}
	};

	constructor(mapping?: Record<string, string[]>, options?: { includeDefaultBase?: boolean }) {
		this.includeDefaultBase = options?.includeDefaultBase ?? true;
		const compiledMapping = compileMapping(mapping ?? null);
		for (const [key, paths] of compiledMapping.entries()) {
			this.compiledEntries.push({ key, paths });
			for (let i = 0; i < paths.length; i++) {
				const path = paths[i]!;
				if (path.category === 'axes' && !this.customAxisIndex.has(path.property)) {
					this.customAxisIndex.set(path.property, this.customAxes.length);
					this.customAxes.push({
						property: path.property as AxisProperty,
						state: { value: 0, held: 0 },
						value: 0,
					});
				}
			}
		}

		window.addEventListener('keydown', this.onKeyDown);
		window.addEventListener('keyup', this.onKeyUp);
		window.addEventListener('blur', this.clearHeldKeys);
		window.addEventListener('pagehide', this.clearHeldKeys);
		if (typeof document !== 'undefined') {
			document.addEventListener('visibilitychange', this.onVisibilityChange);
		}
	}

	/** Removes event listeners and cleans up state. */
	dispose(): void {
		window.removeEventListener('keydown', this.onKeyDown);
		window.removeEventListener('keyup', this.onKeyUp);
		window.removeEventListener('blur', this.clearHeldKeys);
		window.removeEventListener('pagehide', this.clearHeldKeys);
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', this.onVisibilityChange);
		}
		this.keyStates.clear();
		this.keyButtonStates.clear();
	}

	private isKeyPressed(key: string): boolean {
		return this.keyStates.get(key) || false;
	}

	/** Carry physical holds into a new stage's mapping without generating another button press. */
	inheritHeldKeys(previous: KeyboardProvider): void {
		for (const [key, down] of previous.keyStates) {
			if (!down) continue;
			this.keyStates.set(key, true);
			this.keyButtonStates.set(key, {
				pressed: false, released: false, held: previous.keyButtonStates.get(key)?.held || Number.EPSILON,
			});
		}
	}

	private handleButtonState(key: string, delta: number): ButtonState {
		let state = this.keyButtonStates.get(key);
		if (!state) {
			state = { pressed: false, released: false, held: 0 };
			this.keyButtonStates.set(key, state);
		}

		const isPressed = this.isKeyPressed(key);
		state.pressed = isPressed && state.held === 0;
		state.released = !isPressed && state.held > 0;
		state.held = isPressed ? state.held + delta : 0;

		return state;
	}

	/**
	 * Applies custom key mappings using pre-computed flat entries with zero per-frame allocations.
	 */
	private applyCustomMapping(output: InputGamepad, delta: number): void {
		const entries = this.compiledEntries;
		if (entries.length === 0) return;

		const customAxes = this.customAxes;
		for (let i = 0; i < customAxes.length; i++) {
			customAxes[i]!.value = 0;
		}

		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i]!;
			const key = entry.key;
			const paths = entry.paths;
			let buttonState: ButtonState | null = null;

			for (let j = 0; j < paths.length; j++) {
				const path = paths[j]!;
				if (path.category === 'axes') {
					if (this.isKeyPressed(key)) {
						const axisIdx = this.customAxisIndex.get(path.property)!;
						customAxes[axisIdx]!.value += path.axisDirection!;
					}
				} else {
					if (!buttonState) {
						buttonState = this.handleButtonState(key, delta);
					}
					const group = (output as any)[path.category];
					accumulateButtonState(group[path.property], buttonState);
				}
			}
		}

		for (let i = 0; i < customAxes.length; i++) {
			const axis = customAxes[i]!;
			const val = axis.value;
			axis.state.value = val;
			axis.state.held = val !== 0 ? axis.state.held + delta : 0;
			accumulateAnalogState(output.axes[axis.property], axis.state);
		}
	}

	getInput(delta: number): Partial<InputGamepad> {
		const output = this.output;
		resetInputGamepadState(output);

		if (this.includeDefaultBase) {
			const { buttons, directions, shoulders } = output;
			accumulateButtonState(buttons.A, this.handleButtonState('z', delta));
			accumulateButtonState(buttons.B, this.handleButtonState('x', delta));
			accumulateButtonState(buttons.X, this.handleButtonState('a', delta));
			accumulateButtonState(buttons.Y, this.handleButtonState('s', delta));
			accumulateButtonState(buttons.Start, this.handleButtonState(' ', delta));
			accumulateButtonState(buttons.Select, this.handleButtonState('Enter', delta));
			accumulateButtonState(buttons.L, this.handleButtonState('q', delta));
			accumulateButtonState(buttons.R, this.handleButtonState('e', delta));

			accumulateButtonState(directions.Up, this.handleButtonState('ArrowUp', delta));
			accumulateButtonState(directions.Down, this.handleButtonState('ArrowDown', delta));
			accumulateButtonState(directions.Left, this.handleButtonState('ArrowLeft', delta));
			accumulateButtonState(directions.Right, this.handleButtonState('ArrowRight', delta));

			accumulateButtonState(shoulders.LTrigger, this.handleButtonState('Q', delta));
			accumulateButtonState(shoulders.RTrigger, this.handleButtonState('E', delta));
		}

		this.applyCustomMapping(output, delta);
		return output;
	}

	getName(): string {
		return 'keyboard';
	}

	isConnected(): boolean {
		return true;
	}
}
