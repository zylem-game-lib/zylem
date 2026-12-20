import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GamepadProvider } from '../../../src/lib/input/gamepad-provider';
import { InputManager } from '../../../src/lib/input/input-manager';
import { KeyboardProvider } from '../../../src/lib/input/keyboard-provider';
import { MouseProvider } from '../../../src/lib/input/mouse-provider';
import { VirtualTouchProvider } from '../../../src/lib/input/virtual-touch-provider';

function setDocumentHidden(hidden: boolean): void {
	Object.defineProperty(document, 'hidden', {
		configurable: true,
		value: hidden,
	});
}

function createTouchEvent(
	type: string,
	init: { pointerId: number; clientX?: number; clientY?: number },
): PointerEvent {
	const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
	Object.defineProperties(event, {
		pointerId: { configurable: true, value: init.pointerId },
		pointerType: { configurable: true, value: 'touch' },
		clientX: { configurable: true, value: init.clientX ?? 0 },
		clientY: { configurable: true, value: init.clientY ?? 0 },
	});
	return event;
}

function makeFakeGamepad(
	index: number,
	pressedButtons: number[],
	axes: number[] = [0, 0, 0, 0],
): Gamepad {
	const buttons = Array.from({ length: 16 }, (_, i) => ({
		pressed: pressedButtons.includes(i),
		touched: pressedButtons.includes(i),
		value: pressedButtons.includes(i) ? 1 : 0,
	}));
	return { index, buttons, axes } as unknown as Gamepad;
}

describe('input release on window blur, visibilitychange, and pointer exit', () => {
	beforeEach(() => {
		setDocumentHidden(false);
		vi.stubGlobal('navigator', { getGamepads: () => [] });
	});

	afterEach(() => {
		setDocumentHidden(false);
		document.body.replaceChildren();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	describe('KeyboardProvider', () => {
		it('releases held keys and custom axes on window blur and pagehide', () => {
			const input = new InputManager({
				p1: {
					includeDefaults: false,
					key: { ArrowRight: ['axes.Right'], z: ['buttons.A'] },
				},
			});
			try {
				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z' }));

				const held = input.getInputs(1 / 60).p1;
				expect(held.buttons.A.pressed).toBe(true);
				expect(held.buttons.A.held).toBeGreaterThan(0);
				expect(held.axes.Horizontal.value).toBe(1);

				window.dispatchEvent(new Event('blur'));

				const released = input.getInputs(1 / 60).p1;
				expect(released.buttons.A.pressed).toBe(false);
				expect(released.buttons.A.released).toBe(true);
				expect(released.buttons.A.held).toBe(0);
				expect(released.axes.Horizontal.value).toBe(0);
				expect(released.axes.Horizontal.held).toBe(0);

				const idle = input.getInputs(1 / 60).p1;
				expect(idle.buttons.A.pressed).toBe(false);
				expect(idle.buttons.A.released).toBe(false);
				expect(idle.buttons.A.held).toBe(0);

				// Verify pagehide also clears held keys
				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z' }));
				expect(input.getInputs(1 / 60).p1.buttons.A.pressed).toBe(true);
				window.dispatchEvent(new Event('pagehide'));
				const pageHideReleased = input.getInputs(1 / 60).p1;
				expect(pageHideReleased.buttons.A.released).toBe(true);
				expect(pageHideReleased.buttons.A.held).toBe(0);
			} finally {
				input.dispose();
			}
		});

		it('releases held keys when document becomes hidden', () => {
			const provider = new KeyboardProvider();
			try {
				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z' }));
				expect(provider.getInput(1 / 60).buttons?.A.pressed).toBe(true);

				setDocumentHidden(true);
				document.dispatchEvent(new Event('visibilitychange'));

				const released = provider.getInput(1 / 60);
				expect(released.buttons?.A.released).toBe(true);
				expect(released.buttons?.A.held).toBe(0);
			} finally {
				provider.dispose();
			}
		});

		it('clears Shift/CapsLock case-mismatched keyup events', () => {
			const provider = new KeyboardProvider();
			try {
				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
				expect(provider.getInput(1 / 60).buttons?.X.held).toBeGreaterThan(0);

				// Simulate Shift being pressed before releasing the 'a' key
				window.dispatchEvent(new KeyboardEvent('keyup', { key: 'A' }));

				const released = provider.getInput(1 / 60);
				expect(released.buttons?.X.released).toBe(true);
				expect(released.buttons?.X.held).toBe(0);
			} finally {
				provider.dispose();
			}
		});

		it('removes window and document listeners on dispose', () => {
			const winRemove = vi.spyOn(window, 'removeEventListener');
			const docRemove = vi.spyOn(document, 'removeEventListener');
			const provider = new KeyboardProvider();
			provider.dispose();

			expect(winRemove).toHaveBeenCalledWith('blur', expect.any(Function));
			expect(winRemove).toHaveBeenCalledWith('pagehide', expect.any(Function));
			expect(docRemove).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
		});
	});

	describe('MouseProvider', () => {
		function mountCanvas(): HTMLCanvasElement {
			const canvas = document.createElement('canvas');
			document.body.appendChild(canvas);
			return canvas;
		}

		it('releases held buttons when mouseup fires on window outside targetElement', () => {
			const container = document.createElement('div');
			const canvas = document.createElement('canvas');
			container.appendChild(canvas);
			document.body.appendChild(container);

			const provider = new MouseProvider({}, container);
			try {
				canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
				expect(provider.getInput(1 / 60).shoulders?.LTrigger.pressed).toBe(true);

				// Release outside container on window
				window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
				const released = provider.getInput(1 / 60);
				expect(released.shoulders?.LTrigger.released).toBe(true);
				expect(released.shoulders?.LTrigger.held).toBe(0);
			} finally {
				provider.dispose();
			}
		});

		it('clears held buttons, movement deltas, and wheel on blur, visibilitychange, pagehide, and mouseleave', () => {
			const canvas = mountCanvas();
			const provider = new MouseProvider({ wheel: true }, document.body);
			try {
				const triggerHeld = () => {
					canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
					window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, movementX: 50, movementY: -20 }));
					const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, deltaX: 10, deltaY: 20 });
					canvas.dispatchEvent(wheel);
					expect(provider.getInput(1 / 60).shoulders?.LTrigger.held).toBeGreaterThan(0);

					// Queue pending deltas/wheel before leaving window
					window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, movementX: 100, movementY: 40 }));
					const pendingWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, deltaX: 5, deltaY: 15 });
					canvas.dispatchEvent(pendingWheel);
				};

				// 1. window blur
				triggerHeld();
				window.dispatchEvent(new Event('blur'));
				const afterBlur = provider.getInput(1 / 60);
				expect(afterBlur.shoulders?.LTrigger.released).toBe(true);
				expect(afterBlur.shoulders?.LTrigger.held).toBe(0);
				expect(afterBlur.axes?.SecondaryHorizontal.value).toBe(0);
				expect(afterBlur.wheel).toEqual({ x: 0, y: 0 });

				// 2. document visibilitychange (hidden)
				triggerHeld();
				setDocumentHidden(true);
				document.dispatchEvent(new Event('visibilitychange'));
				const afterHidden = provider.getInput(1 / 60);
				expect(afterHidden.shoulders?.LTrigger.released).toBe(true);
				expect(afterHidden.shoulders?.LTrigger.held).toBe(0);
				setDocumentHidden(false);

				// 3. window pagehide
				triggerHeld();
				window.dispatchEvent(new Event('pagehide'));
				const afterPageHide = provider.getInput(1 / 60);
				expect(afterPageHide.shoulders?.LTrigger.released).toBe(true);
				expect(afterPageHide.shoulders?.LTrigger.held).toBe(0);

				// 4. documentElement mouseleave (cursor leaves browser viewport without blurring)
				triggerHeld();
				document.documentElement.dispatchEvent(new MouseEvent('mouseleave'));
				const afterLeave = provider.getInput(1 / 60);
				expect(afterLeave.shoulders?.LTrigger.released).toBe(true);
				expect(afterLeave.shoulders?.LTrigger.held).toBe(0);
			} finally {
				provider.dispose();
			}
		});

		it('reconciles released buttons from MouseEvent.buttons bitmask on mousemove', () => {
			const canvas = mountCanvas();
			const provider = new MouseProvider({}, document.body);
			try {
				canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
				canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 }));
				const held = provider.getInput(1 / 60);
				expect(held.shoulders?.LTrigger.held).toBeGreaterThan(0);
				expect(held.shoulders?.RTrigger.held).toBeGreaterThan(0);

				// Left button (bit 1) released outside window, right button (bit 2) still held
				window.dispatchEvent(new MouseEvent('mousemove', { buttons: 2 }));
				const partial = provider.getInput(1 / 60);
				expect(partial.shoulders?.LTrigger.released).toBe(true);
				expect(partial.shoulders?.LTrigger.held).toBe(0);
				expect(partial.shoulders?.RTrigger.held).toBeGreaterThan(0);

				// Both buttons released
				window.dispatchEvent(new MouseEvent('mousemove', { buttons: 0 }));
				const allReleased = provider.getInput(1 / 60);
				expect(allReleased.shoulders?.RTrigger.released).toBe(true);
				expect(allReleased.shoulders?.RTrigger.held).toBe(0);
			} finally {
				provider.dispose();
			}
		});

		it('clears held buttons when pointer lock exits', () => {
			const canvas = mountCanvas();
			const requestPointerLock = vi.fn();
			Object.defineProperty(document.body, 'requestPointerLock', {
				configurable: true,
				value: requestPointerLock,
			});

			const provider = new MouseProvider({ pointerLock: true }, document.body);
			try {
				Object.defineProperty(document, 'pointerLockElement', {
					configurable: true,
					value: document.body,
				});
				document.dispatchEvent(new Event('pointerlockchange'));

				canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
				expect(provider.getInput(1 / 60).shoulders?.LTrigger.held).toBeGreaterThan(0);

				Object.defineProperty(document, 'pointerLockElement', {
					configurable: true,
					value: null,
				});
				document.dispatchEvent(new Event('pointerlockchange'));

				const released = provider.getInput(1 / 60);
				expect(released.shoulders?.LTrigger.released).toBe(true);
				expect(released.shoulders?.LTrigger.held).toBe(0);
			} finally {
				provider.dispose();
			}
		});

		it('removes all listeners on dispose', () => {
			const winRemove = vi.spyOn(window, 'removeEventListener');
			const docRemove = vi.spyOn(document, 'removeEventListener');
			const htmlRemove = vi.spyOn(document.documentElement, 'removeEventListener');

			const provider = new MouseProvider({}, document.body);
			provider.dispose();

			expect(winRemove).toHaveBeenCalledWith('mouseup', expect.any(Function));
			expect(winRemove).toHaveBeenCalledWith('blur', expect.any(Function));
			expect(winRemove).toHaveBeenCalledWith('pagehide', expect.any(Function));
			expect(docRemove).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
			expect(htmlRemove).toHaveBeenCalledWith('mouseleave', expect.any(Function));
		});
	});

	describe('VirtualTouchProvider', () => {
		it('releases held touch button and joystick on visibilitychange and pagehide', () => {
			const host = document.createElement('div');
			document.body.appendChild(host);
			const provider = new VirtualTouchProvider(
				{
					enabled: true,
					joysticks: {
						left: { size: 120, thumbSize: 48, maxDistance: 40, deadzone: 0 },
						right: false,
					},
				},
				host,
			);
			try {
				const button = host.querySelector('[data-zylem-touch-button="A"]') as HTMLElement;
				const joystick = host.querySelector('[data-zylem-touch-joystick="left"]') as HTMLElement;
				joystick.getBoundingClientRect = () =>
					({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

				button.dispatchEvent(createTouchEvent('pointerdown', { pointerId: 1 }));
				joystick.dispatchEvent(createTouchEvent('pointerdown', { pointerId: 2, clientX: 90, clientY: 50 }));
				const held = provider.getInput(1 / 60);
				expect(held.buttons?.A.held).toBeGreaterThan(0);
				expect(held.axes?.Horizontal.value).toBeGreaterThan(0);

				setDocumentHidden(true);
				document.dispatchEvent(new Event('visibilitychange'));
				const afterHidden = provider.getInput(1 / 60);
				expect(afterHidden.buttons?.A.released).toBe(true);
				expect(afterHidden.buttons?.A.held).toBe(0);
				expect(afterHidden.axes?.Horizontal.value).toBe(0);

				setDocumentHidden(false);
				button.dispatchEvent(createTouchEvent('pointerdown', { pointerId: 3 }));
				expect(provider.getInput(1 / 60).buttons?.A.pressed).toBe(true);

				window.dispatchEvent(new Event('pagehide'));
				const afterPageHide = provider.getInput(1 / 60);
				expect(afterPageHide.buttons?.A.released).toBe(true);
				expect(afterPageHide.buttons?.A.held).toBe(0);
			} finally {
				provider.dispose();
			}
		});
	});

	describe('GamepadProvider', () => {
		it('releases held buttons and axes on blur, visibilitychange, and disconnect, then resumes on focus', () => {
			let currentGamepad: Gamepad | null = makeFakeGamepad(0, [0], [0.75, 0, 0, 0]);
			vi.stubGlobal('navigator', {
				getGamepads: () => [currentGamepad],
			});

			const provider = new GamepadProvider(0);
			try {
				const held = provider.getInput(1 / 60);
				expect(held.buttons?.A.pressed).toBe(true);
				expect(held.buttons?.A.held).toBeGreaterThan(0);
				expect(held.axes?.Horizontal.value).toBeCloseTo(0.75);

				// Blur freezes/suspends gamepad polling and emits one clean release frame
				window.dispatchEvent(new Event('blur'));
				const afterBlur = provider.getInput(1 / 60);
				expect(afterBlur.buttons?.A.released).toBe(true);
				expect(afterBlur.buttons?.A.held).toBe(0);
				expect(afterBlur.axes?.Horizontal.value).toBe(0);

				// Subsequent frames while blurred return empty input
				expect(provider.getInput(1 / 60)).toEqual({});

				// Focus resumes normal polling
				window.dispatchEvent(new Event('focus'));
				const resumed = provider.getInput(1 / 60);
				expect(resumed.buttons?.A.pressed).toBe(true);
				expect(resumed.axes?.Horizontal.value).toBeCloseTo(0.75);

				// Visibility hidden releases cleanly
				setDocumentHidden(true);
				document.dispatchEvent(new Event('visibilitychange'));
				const afterHidden = provider.getInput(1 / 60);
				expect(afterHidden.buttons?.A.released).toBe(true);
				expect(afterHidden.axes?.Horizontal.value).toBe(0);

				setDocumentHidden(false);
				document.dispatchEvent(new Event('visibilitychange'));
				expect(provider.getInput(1 / 60).buttons?.A.pressed).toBe(true);

				// Disconnect releases held buttons cleanly
				currentGamepad = null;
				const disconnectEvent = new Event('gamepaddisconnected') as GamepadEvent;
				Object.defineProperty(disconnectEvent, 'gamepad', { value: { index: 0 } });
				window.dispatchEvent(disconnectEvent);

				const afterDisconnect = provider.getInput(1 / 60);
				expect(afterDisconnect.buttons?.A.released).toBe(true);
				expect(afterDisconnect.buttons?.A.held).toBe(0);
				expect(provider.getInput(1 / 60)).toEqual({});
			} finally {
				provider.dispose();
			}
		});

		it('removes window and document listeners on dispose', () => {
			const winRemove = vi.spyOn(window, 'removeEventListener');
			const docRemove = vi.spyOn(document, 'removeEventListener');
			const provider = new GamepadProvider(0);
			provider.dispose();

			expect(winRemove).toHaveBeenCalledWith('blur', expect.any(Function));
			expect(winRemove).toHaveBeenCalledWith('focus', expect.any(Function));
			expect(winRemove).toHaveBeenCalledWith('pagehide', expect.any(Function));
			expect(docRemove).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
		});
	});
});
