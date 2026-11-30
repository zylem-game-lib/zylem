/** Input
 * 
 * Maximum number of local players is 8.
 * All input can be mapped to a gamepad or keyboard but shares the common
 * interface represented as a gamepad.
 */

export type InputPlayerNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export type InputPlayer = `p${InputPlayerNumber}`;

export interface ButtonState {
	pressed: boolean;
	released: boolean;
	held: number;
}

export interface AnalogState {
	value: number;
	held: number;
}

export interface InputGamepad {
	playerNumber: InputPlayerNumber;
	buttons: {
		A: ButtonState;
		B: ButtonState;
		X: ButtonState;
		Y: ButtonState;
		Start: ButtonState;
		Select: ButtonState;
		L: ButtonState;
		R: ButtonState;
	};
	directions: {
		Up: ButtonState;
		Down: ButtonState;
		Left: ButtonState;
		Right: ButtonState;
	};
	shoulders: {
		LTrigger: ButtonState;
		RTrigger: ButtonState;
	};
	axes: {
		Horizontal: AnalogState;
		Vertical: AnalogState;
		SecondaryHorizontal: AnalogState;
		SecondaryVertical: AnalogState;
	};
	/** Scroll since the previous input frame in CSS pixels. Positive values scroll right and down. */
	wheel?: { x: number; y: number };
	/** Screen-space cursor position (normalized 0..1). Only populated by MouseProvider. */
	pointer?: {
		/** Window-normalized X (0 = left, 1 = right). */
		x: number;
		/** Window-normalized Y (0 = top, 1 = bottom). */
		y: number;
		/** Canvas-center-relative X (−1 = left edge, +1 = right edge). */
		centerX: number;
		/** Canvas-center-relative Y (−1 = top edge, +1 = bottom edge). */
		centerY: number;
	};
}

export type Inputs = Record<InputPlayer, InputGamepad>;

export type ButtonName = keyof InputGamepad['buttons'];
export type InputHandlerCallback = () => void;

export interface InputProvider {
	getInput(delta: number): Partial<InputGamepad>;
	isConnected(): boolean;
	getName(): string;
	dispose?(): void;
}
