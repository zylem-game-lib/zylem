import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useMouse } from '@zylem/game-lib/input';
import { debugState } from '../../../src/lib/debug/debug-state';
import { InputManager } from '../../../src/lib/input/input-manager';

let manager: InputManager;

beforeEach(() => vi.stubGlobal('navigator', { getGamepads: () => [] }));

afterEach(() => {
	manager?.dispose();
	debugState.enabled = false;
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function scroll(target: HTMLElement, deltaX: number, deltaY: number, deltaMode = 0) {
	const event = new WheelEvent('wheel', {
		bubbles: true, cancelable: true, composed: true, deltaX, deltaY, deltaMode,
	});
	// happy-dom models WheelEvent directly on Event, without the inherited mouse coordinates.
	Object.defineProperties(event, { clientX: { value: 300 }, clientY: { value: 50 } });
	target.dispatchEvent(event);
	return event;
}

it('merges pixel, line and page scrolling into one player frame and updates the pointer', () => {
	const host = document.createElement('div');
	const canvas = document.createElement('canvas');
	document.body.append(host);
	host.attachShadow({ mode: 'open' }).append(canvas);
	vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 200));
	manager = new InputManager(useMouse('p2', { wheel: true }), { mouseTargetElement: document.body });
	manager.addInputProvider(2, {
		getName: () => 'second scroll device', isConnected: () => true,
		getInput: vi.fn().mockReturnValueOnce({ wheel: { x: 1, y: -1 } }).mockReturnValue({}),
	});
	scroll(canvas, 2.5, -3.5);
	scroll(canvas, 1, -2, 1);
	expect(scroll(canvas, -1, 1, 2).defaultPrevented).toBe(true);
	const inputs = manager.getInputs(1 / 60);
	expect(inputs.p2.wheel).toEqual({ x: -380.5, y: 163.5 });
	expect(inputs.p2.pointer).toMatchObject({ centerX: 0.5, centerY: -0.5 });
	expect(inputs.p1.wheel).toBeUndefined();
	expect(manager.getInputs(1 / 60).p2.wheel).toEqual({ x: 0, y: 0 });
	expect(inputs.p2.wheel?.y).toBe(163.5);
});

it('only consumes wheel events over the active game canvas while capture is enabled', () => {
	const canvas = document.createElement('canvas');
	const overlay = document.createElement('div');
	document.body.append(canvas, overlay);
	manager = new InputManager(useMouse('p1'), { mouseTargetElement: document.body });
	expect(scroll(canvas, 0, 8).defaultPrevented).toBe(false);
	manager.configure(useMouse('p1', { wheel: true }));
	expect(scroll(overlay, 0, 4).defaultPrevented).toBe(false);
	expect(scroll(canvas, 0, 8).defaultPrevented).toBe(true);
	debugState.enabled = true;
	expect(scroll(canvas, 0, 2).defaultPrevented).toBe(false);
	expect(manager.getInputs(1 / 60).p1.wheel?.y).toBe(0);
	debugState.enabled = false;
	manager.configure(useMouse('p1'));
	expect(scroll(canvas, 0, 8).defaultPrevented).toBe(false);
	expect(manager.getInputs(1 / 60).p1.wheel).toBeUndefined();
	manager.configure(useMouse('p1', { wheel: true }));
	manager.dispose();
	expect(scroll(canvas, 0, 8).defaultPrevented).toBe(false);
});
