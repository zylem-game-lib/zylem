import { InputProvider, AnalogState, ButtonState, InputGamepad } from './input';
import { createInputGamepadState } from './input-state';

const EMPTY_GAMEPAD_INPUT: Partial<InputGamepad> = Object.freeze({});

export class GamepadProvider implements InputProvider {
	private gamepadIndex: number;
	private connected: boolean = false;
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

	constructor(gamepadIndex: number) {
		this.gamepadIndex = gamepadIndex;
		if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
			const existing = navigator.getGamepads();
			this.connected = Boolean(existing && existing[this.gamepadIndex]);
		}
		window.addEventListener('gamepadconnected', this.onConnected);
		window.addEventListener('gamepaddisconnected', this.onDisconnected);
	}

	/** Removes event listeners and cleans up state. */
	dispose(): void {
		window.removeEventListener('gamepadconnected', this.onConnected);
		window.removeEventListener('gamepaddisconnected', this.onDisconnected);
	}

	private updateButtonState(state: ButtonState, index: number, gamepad: Gamepad, delta: number): void {
		const isPressed = Boolean(gamepad.buttons[index]?.pressed);
		state.pressed = isPressed && state.held === 0;
		state.released = !isPressed && state.held > 0;
		state.held = isPressed ? state.held + delta : 0;
	}

	private updateAnalogState(state: AnalogState, index: number, gamepad: Gamepad, delta: number): void {
		const val = gamepad.axes[index] ?? 0;
		state.value = val;
		state.held = val !== 0 ? state.held + delta : 0;
	}

	getInput(delta: number): Partial<InputGamepad> {
		if (!this.connected) return EMPTY_GAMEPAD_INPUT;
		const gamepad = navigator.getGamepads()[this.gamepadIndex];
		if (!gamepad) return EMPTY_GAMEPAD_INPUT;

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