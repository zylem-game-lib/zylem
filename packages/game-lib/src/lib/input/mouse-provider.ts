import { InputProvider, AnalogState, ButtonState, InputGamepad } from './input';
import {
	accumulateAnalogState,
	accumulateButtonState,
	compileMapping,
	createInputGamepadState,
	PropertyPath,
	resetInputGamepadState,
} from './input-state';
import { MouseConfig } from '../game/game-interfaces';
import { debugState } from '../debug/debug-state';
import { subscribe } from 'valtio/vanilla';

const DEFAULT_SENSITIVITY = 0.002;
const PIXELS_PER_WHEEL_LINE = 16;

type MouseAxisProperty = keyof InputGamepad['axes'];

interface CompiledMouseEntry {
	lowerKey: string;
	buttonIndex: number;
	paths: PropertyPath[];
}

interface CustomMouseAxisEntry {
	property: MouseAxisProperty;
	state: AnalogState;
	value: number;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function buttonToButtonsMask(button: number): number {
	switch (button) {
		case 0: return 1;
		case 1: return 4;
		case 2: return 2;
		case 3: return 8;
		case 4: return 16;
		default: return 0;
	}
}

function resolveGameCanvas(root: HTMLElement): HTMLCanvasElement | null {
	if (root instanceof HTMLCanvasElement) {
		return root;
	}
	const direct = root.querySelector('canvas') ?? root.shadowRoot?.querySelector('canvas');
	if (direct instanceof HTMLCanvasElement) {
		return direct;
	}
	for (const el of root.querySelectorAll('*')) {
		const shadow = (el as HTMLElement).shadowRoot;
		if (!shadow) continue;
		const nested = shadow.querySelector('canvas');
		if (nested instanceof HTMLCanvasElement) {
			return nested;
		}
	}
	return null;
}

/**
 * Maps mouse movement and button input to the InputGamepad interface.
 *
 * Default mapping:
 *  - Mouse movement X/Y -> axes.SecondaryHorizontal / axes.SecondaryVertical
 *  - Left click   -> shoulders.LTrigger
 *  - Right click  -> shoulders.RTrigger
 *
 * Supports optional pointer lock for FPS-style camera control, or
 * screen-center look (free cursor mapped from canvas center).
 */
export class MouseProvider implements InputProvider {
	private buttonStates = new Map<number, ButtonState>();
	private analogStates = new Map<string, AnalogState>();
	private readonly compiledEntries: CompiledMouseEntry[] = [];
	private readonly customAxes: CustomMouseAxisEntry[] = [];
	private readonly customAxisIndex = new Map<string, number>();
	private readonly output: InputGamepad = createInputGamepadState(1);
	private readonly pointerSlot: NonNullable<InputGamepad['pointer']> = {
		x: 0.5,
		y: 0.5,
		centerX: 0,
		centerY: 0,
	};
	private readonly wheelSlot: NonNullable<InputGamepad['wheel']> = { x: 0, y: 0 };

	private movementX = 0;
	private movementY = 0;
	private readonly captureWheel: boolean;
	private wheelX = 0;
	private wheelY = 0;

	private pointerX = 0.5;
	private pointerY = 0.5;
	private pointerCenterX = 0;
	private pointerCenterY = 0;

	private mouseButtonDown = new Set<number>();

	private sensitivity: number;
	private usePointerLock: boolean;
	private lookMode: 'delta' | 'screenCenter';
	private isLocked = false;

	private targetElement: HTMLElement;
	private debugUnsubscribe: (() => void) | null = null;

	private updatePointerPosition(clientX: number, clientY: number, canvas = resolveGameCanvas(this.targetElement)): void {
		this.pointerX = clientX / window.innerWidth;
		this.pointerY = clientY / window.innerHeight;

		if (canvas) {
			const rect = canvas.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) {
				const cx = rect.left + rect.width / 2;
				const cy = rect.top + rect.height / 2;
				this.pointerCenterX = clamp((clientX - cx) / (rect.width / 2), -1, 1);
				this.pointerCenterY = clamp((clientY - cy) / (rect.height / 2), -1, 1);
				return;
			}
		}

		this.pointerCenterX = clamp((this.pointerX - 0.5) * 2, -1, 1);
		this.pointerCenterY = clamp((this.pointerY - 0.5) * 2, -1, 1);
	}

	// --- bound event handlers ---

	private reconcileButtons(buttonsMask: number | undefined): void {
		if (this.mouseButtonDown.size === 0 || typeof buttonsMask !== 'number') return;
		for (const button of this.mouseButtonDown) {
			const mask = buttonToButtonsMask(button);
			if (mask !== 0 && (buttonsMask & mask) === 0) {
				this.mouseButtonDown.delete(button);
			}
		}
	}

	private clearHeldState = () => {
		this.mouseButtonDown.clear();
		this.movementX = 0;
		this.movementY = 0;
		this.wheelX = 0;
		this.wheelY = 0;
	};

	private onVisibilityChange = () => {
		if (typeof document !== 'undefined' && document.hidden) {
			this.clearHeldState();
		}
	};

	private onDocumentMouseLeave = () => {
		if (!this.isLocked) {
			this.clearHeldState();
		}
	};

	private onMouseMove = (e: MouseEvent) => {
		this.reconcileButtons(e.buttons);
		this.updatePointerPosition(e.clientX, e.clientY);

		if (debugState.enabled || this.lookMode === 'screenCenter') {
			return;
		}

		this.movementX += e.movementX;
		this.movementY += e.movementY;
	};

	private onMouseDown = (e: MouseEvent) => {
		const target = e.target as Element | null;
		const isGameCanvas = target instanceof HTMLCanvasElement
			&& this.targetElement.contains(target);

		if (!isGameCanvas) return;

		this.mouseButtonDown.add(e.button);
		if (this.usePointerLock && !this.isLocked && !debugState.enabled) {
			this.targetElement.requestPointerLock();
		}
	};

	private onMouseUp = (e: MouseEvent) => {
		this.mouseButtonDown.delete(e.button);
	};

	private onWheel = (event: WheelEvent) => {
		if (debugState.enabled) return;
		const canvas = resolveGameCanvas(this.targetElement);
		if (!canvas || !event.composedPath().includes(canvas)) return;

		const mode = event.deltaMode;
		const page = mode === WheelEvent.DOM_DELTA_PAGE ? canvas.getBoundingClientRect() : undefined;
		const unit = mode === WheelEvent.DOM_DELTA_LINE ? PIXELS_PER_WHEEL_LINE : 1;
		this.wheelX += event.deltaX * (page?.width ?? unit);
		this.wheelY += event.deltaY * (page?.height ?? unit);
		this.updatePointerPosition(event.clientX, event.clientY, canvas);
		event.preventDefault();
	};

	private onContextMenu = (e: MouseEvent) => {
		e.preventDefault();
	};

	private onPointerLockChange = () => {
		const locked = document.pointerLockElement === this.targetElement;
		if (this.isLocked && !locked) {
			this.clearHeldState();
		}
		this.isLocked = locked;
	};

	constructor(config?: MouseConfig, targetElement?: HTMLElement) {
		this.sensitivity = config?.sensitivity ?? DEFAULT_SENSITIVITY;
		this.lookMode = config?.lookMode ?? 'delta';
		this.usePointerLock = config?.pointerLock ?? false;
		this.captureWheel = config?.wheel ?? false;
		const compiledMapping = compileMapping(config?.mapping ?? null);
		for (const [key, paths] of compiledMapping.entries()) {
			const lowerKey = key.toLowerCase();
			this.compiledEntries.push({
				lowerKey,
				buttonIndex: this.buttonIndexForAction(lowerKey),
				paths,
			});
			for (let i = 0; i < paths.length; i++) {
				const path = paths[i]!;
				if (path.category === 'axes' && !this.customAxisIndex.has(path.property)) {
					this.customAxisIndex.set(path.property, this.customAxes.length);
					this.customAxes.push({
						property: path.property as MouseAxisProperty,
						state: { value: 0, held: 0 },
						value: 0,
					});
				}
			}
		}

		this.targetElement = targetElement ?? document.body;

		// Listen for movement and button release on `window` so deltas and releases
		// are still received during pointer lock or when the cursor leaves the target.
		window.addEventListener('mousemove', this.onMouseMove);
		window.addEventListener('mouseup', this.onMouseUp);
		window.addEventListener('blur', this.clearHeldState);
		window.addEventListener('pagehide', this.clearHeldState);
		if (typeof document !== 'undefined') {
			document.addEventListener('visibilitychange', this.onVisibilityChange);
			document.documentElement?.addEventListener('mouseleave', this.onDocumentMouseLeave);
		}
		this.targetElement.addEventListener('mousedown', this.onMouseDown);
		this.targetElement.addEventListener('contextmenu', this.onContextMenu);
		if (this.captureWheel) this.targetElement.addEventListener('wheel', this.onWheel, { passive: false });

		if (this.usePointerLock) {
			document.addEventListener('pointerlockchange', this.onPointerLockChange);
			this.debugUnsubscribe = subscribe(debugState, () => {
				if (debugState.enabled && document.pointerLockElement === this.targetElement) {
					document.exitPointerLock();
				}
			});
		}
	}

	/** Removes all event listeners and cleans up state. */
	dispose(): void {
		window.removeEventListener('mousemove', this.onMouseMove);
		window.removeEventListener('mouseup', this.onMouseUp);
		window.removeEventListener('blur', this.clearHeldState);
		window.removeEventListener('pagehide', this.clearHeldState);
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', this.onVisibilityChange);
			document.documentElement?.removeEventListener('mouseleave', this.onDocumentMouseLeave);
		}
		this.targetElement.removeEventListener('mousedown', this.onMouseDown);
		this.targetElement.removeEventListener('contextmenu', this.onContextMenu);
		this.targetElement.removeEventListener('wheel', this.onWheel);
		document.removeEventListener('pointerlockchange', this.onPointerLockChange);
		this.debugUnsubscribe?.();
		this.debugUnsubscribe = null;

		if (this.isLocked) {
			document.exitPointerLock();
		}

		this.buttonStates.clear();
		this.analogStates.clear();
		this.clearHeldState();
	}

	// --- state helpers ---

	private handleMouseButton(button: number, delta: number): ButtonState {
		let state = this.buttonStates.get(button);
		if (!state) {
			state = { pressed: false, released: false, held: 0 };
			this.buttonStates.set(button, state);
		}

		const isPressed = this.mouseButtonDown.has(button);
		state.pressed = isPressed && state.held === 0;
		state.released = !isPressed && state.held > 0;
		state.held = isPressed ? state.held + delta : 0;

		return state;
	}

	private handleMovementAxis(axis: 'x' | 'y', delta: number): AnalogState {
		let state = this.analogStates.get(axis);
		if (!state) {
			state = { value: 0, held: 0 };
			this.analogStates.set(axis, state);
		}

		const raw = axis === 'x' ? this.movementX : this.movementY;
		state.value = Math.max(-1, Math.min(1, raw * this.sensitivity));
		state.held = state.value !== 0 ? state.held + delta : 0;

		return state;
	}

	// --- custom mapping ---

	/**
	 * Applies custom MouseMapping on top of the base input with zero per-frame allocations.
	 * Mouse action keys: 'leftButton', 'rightButton', 'middleButton', 'moveX', 'moveY'.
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
			const lowerKey = entry.lowerKey;
			const buttonIndex = entry.buttonIndex;
			const paths = entry.paths;

			for (let j = 0; j < paths.length; j++) {
				const path = paths[j]!;
				if (path.category === 'axes') {
					const axisIdx = this.customAxisIndex.get(path.property)!;
					if (lowerKey === 'movex') {
						customAxes[axisIdx]!.value +=
							Math.max(-1, Math.min(1, this.movementX * this.sensitivity)) * path.axisDirection!;
					} else if (lowerKey === 'movey') {
						customAxes[axisIdx]!.value +=
							Math.max(-1, Math.min(1, this.movementY * this.sensitivity)) * path.axisDirection!;
					} else if (buttonIndex >= 0 && this.mouseButtonDown.has(buttonIndex)) {
						customAxes[axisIdx]!.value += path.axisDirection!;
					}
				} else if (buttonIndex >= 0) {
					const buttonState = this.handleMouseButton(buttonIndex, delta);
					const group = (output as any)[path.category];
					accumulateButtonState(group[path.property], buttonState);
				}
			}
		}

		for (let i = 0; i < customAxes.length; i++) {
			const axis = customAxes[i]!;
			const val = axis.value;
			axis.state.value = Math.max(-1, Math.min(1, val));
			axis.state.held = val !== 0 ? axis.state.held + delta : 0;
			accumulateAnalogState(output.axes[axis.property], axis.state);
		}
	}

	private buttonIndexForAction(action: string): number {
		switch (action) {
			case 'leftbutton': return 0;
			case 'middlebutton': return 1;
			case 'rightbutton': return 2;
			default: return -1;
		}
	}

	// --- InputProvider interface ---

	getInput(delta: number): Partial<InputGamepad> {
		if (debugState.enabled) {
			this.movementX = 0;
			this.movementY = 0;
		}

		const output = this.output;
		resetInputGamepadState(output);

		if (this.lookMode === 'delta') {
			accumulateAnalogState(output.axes.SecondaryHorizontal, this.handleMovementAxis('x', delta));
			accumulateAnalogState(output.axes.SecondaryVertical, this.handleMovementAxis('y', delta));
		}

		accumulateButtonState(output.shoulders.LTrigger, this.handleMouseButton(0, delta));
		accumulateButtonState(output.shoulders.RTrigger, this.handleMouseButton(2, delta));

		this.pointerSlot.x = this.pointerX;
		this.pointerSlot.y = this.pointerY;
		this.pointerSlot.centerX = this.pointerCenterX;
		this.pointerSlot.centerY = this.pointerCenterY;
		output.pointer = this.pointerSlot;

		// Reset accumulated movement for this frame
		if (this.captureWheel) {
			if (debugState.enabled) {
				this.wheelSlot.x = 0;
				this.wheelSlot.y = 0;
			} else {
				this.wheelSlot.x = this.wheelX;
				this.wheelSlot.y = this.wheelY;
			}
			output.wheel = this.wheelSlot;
			this.wheelX = 0;
			this.wheelY = 0;
		}

		this.applyCustomMapping(output, delta);
		this.movementX = 0;
		this.movementY = 0;

		return output;
	}

	getName(): string {
		return 'mouse';
	}

	isConnected(): boolean {
		return true;
	}
}
