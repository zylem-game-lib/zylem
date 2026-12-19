import { InputGamepad, ButtonState, AnalogState, InputPlayerNumber } from './input';

/**
 * Represents a direct property path for efficient state updates.
 * Avoids string parsing on every frame.
 */
export interface PropertyPath {
	category: 'buttons' | 'directions' | 'shoulders' | 'axes';
	property: string;
	/** Axis contribution direction: -1 or 1. Only present for axes paths. */
	axisDirection?: -1 | 1;
}

/**
 * Pre-computed mapping from keyboard key to input properties.
 * Built once at initialization to avoid per-frame string parsing.
 */
type CompiledMapping = Map<string, PropertyPath[]>;

/**
 * Creates a default ButtonState
 */
function createButtonState(): ButtonState {
	return { pressed: false, released: false, held: 0 };
}

/**
 * Creates a default AnalogState
 */
function createAnalogState(): AnalogState {
	return { value: 0, held: 0 };
}

/**
 * Creates a fresh InputGamepad state object
 */
export function createInputGamepadState(playerNumber: InputPlayerNumber): InputGamepad {
	return {
		playerNumber,
		buttons: {
			A: createButtonState(),
			B: createButtonState(),
			X: createButtonState(),
			Y: createButtonState(),
			Start: createButtonState(),
			Select: createButtonState(),
			L: createButtonState(),
			R: createButtonState(),
		},
		directions: {
			Up: createButtonState(),
			Down: createButtonState(),
			Left: createButtonState(),
			Right: createButtonState(),
		},
		shoulders: {
			LTrigger: createButtonState(),
			RTrigger: createButtonState(),
		},
		axes: {
			Horizontal: createAnalogState(),
			Vertical: createAnalogState(),
			SecondaryHorizontal: createAnalogState(),
			SecondaryVertical: createAnalogState(),
		},
	};
}

function resetButtonState(state: ButtonState): void {
	state.pressed = false;
	state.released = false;
	state.held = 0;
}

function resetAnalogState(state: AnalogState): void {
	state.value = 0;
	state.held = 0;
}

/**
 * Resets all button, direction, shoulder, axis, pointer, and wheel fields
 * on a preallocated InputGamepad in place with zero allocations.
 */
export function resetInputGamepadState(gamepad: InputGamepad): void {
	const { buttons, directions, shoulders, axes } = gamepad;
	resetButtonState(buttons.A);
	resetButtonState(buttons.B);
	resetButtonState(buttons.X);
	resetButtonState(buttons.Y);
	resetButtonState(buttons.Start);
	resetButtonState(buttons.Select);
	resetButtonState(buttons.L);
	resetButtonState(buttons.R);

	resetButtonState(directions.Up);
	resetButtonState(directions.Down);
	resetButtonState(directions.Left);
	resetButtonState(directions.Right);

	resetButtonState(shoulders.LTrigger);
	resetButtonState(shoulders.RTrigger);

	resetAnalogState(axes.Horizontal);
	resetAnalogState(axes.Vertical);
	resetAnalogState(axes.SecondaryHorizontal);
	resetAnalogState(axes.SecondaryVertical);

	gamepad.pointer = undefined;
	gamepad.wheel = undefined;
}

/** In-place scalar accumulation of ButtonState (zero allocation, no aliasing). */
export function accumulateButtonState(target: ButtonState, source: ButtonState | undefined): void {
	if (!source) return;
	if (source.pressed) target.pressed = true;
	if (source.released) target.released = true;
	target.held += source.held;
}

/** In-place scalar accumulation of AnalogState (zero allocation, no aliasing). */
export function accumulateAnalogState(target: AnalogState, source: AnalogState | undefined): void {
	if (!source) return;
	target.value += source.value;
	target.held += source.held;
}

/**
 * Accumulates a provider's Partial<InputGamepad> into a preallocated target
 * InputGamepad using preallocated pointer/wheel scratch slots (zero allocation).
 */
export function accumulateInputGamepad(
	target: InputGamepad,
	source: Partial<InputGamepad>,
	pointerSlot: NonNullable<InputGamepad['pointer']>,
	wheelSlot: NonNullable<InputGamepad['wheel']>,
): void {
	const sb = source.buttons;
	if (sb) {
		const tb = target.buttons;
		accumulateButtonState(tb.A, sb.A);
		accumulateButtonState(tb.B, sb.B);
		accumulateButtonState(tb.X, sb.X);
		accumulateButtonState(tb.Y, sb.Y);
		accumulateButtonState(tb.Start, sb.Start);
		accumulateButtonState(tb.Select, sb.Select);
		accumulateButtonState(tb.L, sb.L);
		accumulateButtonState(tb.R, sb.R);
	}

	const sd = source.directions;
	if (sd) {
		const td = target.directions;
		accumulateButtonState(td.Up, sd.Up);
		accumulateButtonState(td.Down, sd.Down);
		accumulateButtonState(td.Left, sd.Left);
		accumulateButtonState(td.Right, sd.Right);
	}

	const ss = source.shoulders;
	if (ss) {
		const ts = target.shoulders;
		accumulateButtonState(ts.LTrigger, ss.LTrigger);
		accumulateButtonState(ts.RTrigger, ss.RTrigger);
	}

	const sa = source.axes;
	if (sa) {
		const ta = target.axes;
		accumulateAnalogState(ta.Horizontal, sa.Horizontal);
		accumulateAnalogState(ta.Vertical, sa.Vertical);
		accumulateAnalogState(ta.SecondaryHorizontal, sa.SecondaryHorizontal);
		accumulateAnalogState(ta.SecondaryVertical, sa.SecondaryVertical);
	}

	if (source.pointer) {
		pointerSlot.x = source.pointer.x;
		pointerSlot.y = source.pointer.y;
		pointerSlot.centerX = source.pointer.centerX;
		pointerSlot.centerY = source.pointer.centerY;
		target.pointer = pointerSlot;
	}

	if (source.wheel) {
		if (!target.wheel) {
			wheelSlot.x = source.wheel.x;
			wheelSlot.y = source.wheel.y;
			target.wheel = wheelSlot;
		} else {
			wheelSlot.x += source.wheel.x;
			wheelSlot.y += source.wheel.y;
		}
	}
}

/**
 * Compiles a keyboard mapping into efficient property paths.
 * This is done once at initialization instead of every frame.
 * 
 * @param mapping - Raw mapping from config (e.g., { 'w': ['directions.Up'] })
 * @returns Compiled mapping for O(1) lookups
 */
export function compileMapping(mapping: Record<string, string[]> | null): CompiledMapping {
	const compiled = new Map<string, PropertyPath[]>();
	
	if (!mapping) return compiled;

	for (const [key, targets] of Object.entries(mapping)) {
		if (!targets || targets.length === 0) continue;
		
		const paths: PropertyPath[] = [];
		
		for (const target of targets) {
			const [rawCategory, rawName] = (target || '').split('.');
			if (!rawCategory || !rawName) continue;
			
			const category = rawCategory.toLowerCase();
			const nameKey = rawName.toLowerCase();
			
			// Map category and property name
			if (category === 'buttons') {
				const propertyMap: Record<string, string> = {
					'a': 'A', 'b': 'B', 'x': 'X', 'y': 'Y',
					'start': 'Start', 'select': 'Select',
					'l': 'L', 'r': 'R',
				};
				const prop = propertyMap[nameKey];
				if (prop) {
					paths.push({ category: 'buttons', property: prop });
				}
			} else if (category === 'directions') {
				const propertyMap: Record<string, string> = {
					'up': 'Up', 'down': 'Down', 'left': 'Left', 'right': 'Right',
				};
				const prop = propertyMap[nameKey];
				if (prop) {
					paths.push({ category: 'directions', property: prop });
				}
			} else if (category === 'shoulders') {
				const propertyMap: Record<string, string> = {
					'ltrigger': 'LTrigger', 'rtrigger': 'RTrigger',
				};
				const prop = propertyMap[nameKey];
				if (prop) {
					paths.push({ category: 'shoulders', property: prop });
				}
			} else if (category === 'axes') {
				// Axis targets use directional names: axes.Left, axes.Right, axes.Up, axes.Down
				// Right stick: axes.RightLeft, axes.RightRight, axes.RightUp, axes.RightDown
				const axisMap: Record<string, { property: string; direction: -1 | 1 }> = {
					'left': { property: 'Horizontal', direction: -1 },
					'right': { property: 'Horizontal', direction: 1 },
					'up': { property: 'Vertical', direction: -1 },
					'down': { property: 'Vertical', direction: 1 },
					'secondaryleft': { property: 'SecondaryHorizontal', direction: -1 },
					'secondaryright': { property: 'SecondaryHorizontal', direction: 1 },
					'secondaryup': { property: 'SecondaryVertical', direction: -1 },
					'secondarydown': { property: 'SecondaryVertical', direction: 1 },
				};
				const axis = axisMap[nameKey];
				if (axis) {
					paths.push({ category: 'axes', property: axis.property, axisDirection: axis.direction });
				}
			}
		}
		
		if (paths.length > 0) {
			compiled.set(key, paths);
		}
	}
	
	return compiled;
}

/**
 * Merges two ButtonStates efficiently
 */
export function mergeButtonState(a: ButtonState | undefined, b: ButtonState | undefined): ButtonState {
	if (!a && !b) return createButtonState();
	if (!a) return { ...b! };
	if (!b) return { ...a };
	
	return {
		pressed: a.pressed || b.pressed,
		released: a.released || b.released,
		held: a.held + b.held,
	};
}

/**
 * Merges two AnalogStates efficiently
 */
export function mergeAnalogState(a: AnalogState | undefined, b: AnalogState | undefined): AnalogState {
	if (!a && !b) return createAnalogState();
	if (!a) return { ...b! };
	if (!b) return { ...a };
	
	return {
		value: a.value + b.value,
		held: a.held + b.held,
	};
}

/** Add scroll contributions from providers assigned to the same player. */
export function mergeWheel(a: InputGamepad['wheel'], b: InputGamepad['wheel']): InputGamepad['wheel'] {
	if (!a || !b) return a ?? b;
	return { x: a.x + b.x, y: a.y + b.y };
}

/**
 * Merges two InputGamepad objects efficiently.
 * Reuses the target object structure to minimize allocations.
 */
export function mergeInputGamepads(target: InputGamepad, source: Partial<InputGamepad>): void {
	// Merge buttons
	if (source.buttons) {
		target.buttons.A = mergeButtonState(target.buttons.A, source.buttons.A);
		target.buttons.B = mergeButtonState(target.buttons.B, source.buttons.B);
		target.buttons.X = mergeButtonState(target.buttons.X, source.buttons.X);
		target.buttons.Y = mergeButtonState(target.buttons.Y, source.buttons.Y);
		target.buttons.Start = mergeButtonState(target.buttons.Start, source.buttons.Start);
		target.buttons.Select = mergeButtonState(target.buttons.Select, source.buttons.Select);
		target.buttons.L = mergeButtonState(target.buttons.L, source.buttons.L);
		target.buttons.R = mergeButtonState(target.buttons.R, source.buttons.R);
	}
	
	// Merge directions
	if (source.directions) {
		target.directions.Up = mergeButtonState(target.directions.Up, source.directions.Up);
		target.directions.Down = mergeButtonState(target.directions.Down, source.directions.Down);
		target.directions.Left = mergeButtonState(target.directions.Left, source.directions.Left);
		target.directions.Right = mergeButtonState(target.directions.Right, source.directions.Right);
	}
	
	// Merge shoulders
	if (source.shoulders) {
		target.shoulders.LTrigger = mergeButtonState(target.shoulders.LTrigger, source.shoulders.LTrigger);
		target.shoulders.RTrigger = mergeButtonState(target.shoulders.RTrigger, source.shoulders.RTrigger);
	}
	
	// Merge axes
	if (source.axes) {
		target.axes.Horizontal = mergeAnalogState(target.axes.Horizontal, source.axes.Horizontal);
		target.axes.Vertical = mergeAnalogState(target.axes.Vertical, source.axes.Vertical);
		target.axes.SecondaryHorizontal = mergeAnalogState(target.axes.SecondaryHorizontal, source.axes.SecondaryHorizontal);
		target.axes.SecondaryVertical = mergeAnalogState(target.axes.SecondaryVertical, source.axes.SecondaryVertical);
	}

	// Pointer: last-write-wins (not additive)
	if (source.pointer) {
		target.pointer = source.pointer;
	}
	if (source.wheel) {
		target.wheel = mergeWheel(target.wheel, source.wheel);
	}
}
