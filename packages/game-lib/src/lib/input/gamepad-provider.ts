import { InputProvider, AnalogState, ButtonState, InputGamepad } from './input';
import { createInputGamepadState, resetInputGamepadState } from './input-state';

const EMPTY_GAMEPAD_INPUT: Partial<InputGamepad> = Object.freeze({});

function releaseButtonState(state: ButtonState): void {
	state.pressed = false;
	state.released = state.held > 0;
	state.held = 0;
}

function releaseAnalogState(state: AnalogState): void {
	state.value = 0;
	state.held = 0;
}

export class GamepadProvider implements InputProvider {
	private gamepadIndex: number;
	private connected: boolean = false;
	private suspended: boolean = false;
	private hasActiveInput: boolean = false;
	private readonly output: InputGamepad = createInputGamepadState(1);

	private onConnected = (e: GamepadEvent) => {
		if (e.gamepad.index === this.gamepadIndex) {
			this.connected = true;
		}
	};
	private onDisconnected = (e: GamepadEvent) => {
		if (e.gamepad.index === this.gamepadIndex) {
			this.connected = false;
		}
	};
	private onWindowBlur = () => {
		this.suspended = true;
	};
	private onWindowFocus = () => {
		if (typeof document === 'undefined' || !document.hidden) {
			this.suspended = false;
		}
	};
	private onVisibilityChange = () => {
		if (typeof document === 'undefined') return;
		this.suspended = document.hidden;
	};

	constructor(gamepadIndex: number) {
		this.gamepadIndex = gamepadIndex;
		if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
			const existing = navigator.getGamepads();
			this.connected = Boolean(existing && existing[this.gamepadIndex]);
		}
		window.addEventListener('gamepadconnected', this.onConnected);
		window.addEventListener('gamepaddisconnected', this.onDisconnected);
		window.addEventListener('blur', this.onWindowBlur);
		window.addEventListener('focus', this.onWindowFocus);
		window.addEventListener('pagehide', this.onWindowBlur);
		if (typeof document !== 'undefined') {
			document.addEventListener('visibilitychange', this.onVisibilityChange);
		}
	}

	/** Removes event listeners and cleans up state. */
	dispose(): void {
		window.removeEventListener('gamepadconnected', this.onConnected);
		window.removeEventListener('gamepaddisconnected', this.onDisconnected);
		window.removeEventListener('blur', this.onWindowBlur);
		window.removeEventListener('focus', this.onWindowFocus);
		window.removeEventListener('pagehide', this.onWindowBlur);
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', this.onVisibilityChange);
		}
		resetInputGamepadState(this.output);
		this.hasActiveInput = false;
		this.suspended = false;
	}

	private updateButtonState(state: ButtonState, index: number, gamepad: Gamepad, delta: number): void {
		const isPressed = Boolean(gamepad.buttons[index]?.pressed);
		state.pressed = isPressed && state.held === 0;
		state.released = !isPressed && state.held > 0;
		state.held = isPressed ? state.held + delta : 0;
		if (isPressed) this.hasActiveInput = true;
	}

	private updateAnalogState(state: AnalogState, index: number, gamepad: Gamepad, delta: number): void {
		const val = gamepad.axes[index] ?? 0;
		state.value = val;
		state.held = val !== 0 ? state.held + delta : 0;
		if (val !== 0) this.hasActiveInput = true;
	}

	private releaseAllInputs(): Partial<InputGamepad> {
		if (!this.hasActiveInput) return EMPTY_GAMEPAD_INPUT;
		this.hasActiveInput = false;

		const { buttons, directions, axes, shoulders } = this.output;
		releaseButtonState(buttons.A);
		releaseButtonState(buttons.B);
		releaseButtonState(buttons.X);
		releaseButtonState(buttons.Y);
		releaseButtonState(buttons.Start);
		releaseButtonState(buttons.Select);
		releaseButtonState(buttons.L);
		releaseButtonState(buttons.R);

		releaseButtonState(directions.Up);
		releaseButtonState(directions.Down);
		releaseButtonState(directions.Left);
		releaseButtonState(directions.Right);

		releaseButtonState(shoulders.LTrigger);
		releaseButtonState(shoulders.RTrigger);

		releaseAnalogState(axes.Horizontal);
		releaseAnalogState(axes.Vertical);
		releaseAnalogState(axes.SecondaryHorizontal);
		releaseAnalogState(axes.SecondaryVertical);

		return this.output;
	}

	getInput(delta: number): Partial<InputGamepad> {
		if (this.suspended || !this.connected) return this.releaseAllInputs();
		const gamepad = navigator.getGamepads()[this.gamepadIndex];
		if (!gamepad) return this.releaseAllInputs();

		this.hasActiveInput = false;
		const { buttons, directions, axes, shoulders } = this.output;
		this.updateButtonState(buttons.A, 0, gamepad, delta);
		this.updateButtonState(buttons.B, 1, gamepad, delta);
		this.updateButtonState(buttons.X, 2, gamepad, delta);
		this.updateButtonState(buttons.Y, 3, gamepad, delta);
		this.updateButtonState(buttons.Start, 9, gamepad, delta);
		this.updateButtonState(buttons.Select, 8, gamepad, delta);
		this.updateButtonState(buttons.L, 4, gamepad, delta);
		this.updateButtonState(buttons.R, 5, gamepad, delta);

		this.updateButtonState(directions.Up, 12, gamepad, delta);
		this.updateButtonState(directions.Down, 13, gamepad, delta);
		this.updateButtonState(directions.Left, 14, gamepad, delta);
		this.updateButtonState(directions.Right, 15, gamepad, delta);

		this.updateAnalogState(axes.Horizontal, 0, gamepad, delta);
		this.updateAnalogState(axes.Vertical, 1, gamepad, delta);
		this.updateAnalogState(axes.SecondaryHorizontal, 2, gamepad, delta);
		this.updateAnalogState(axes.SecondaryVertical, 3, gamepad, delta);

		this.updateButtonState(shoulders.LTrigger, 6, gamepad, delta);
		this.updateButtonState(shoulders.RTrigger, 7, gamepad, delta);

		return this.output;
	}

	getName(): string {
		return `gamepad-${this.gamepadIndex + 1}`;
	}

	isConnected(): boolean {
		return this.connected;
	}
}