import { expect, it, vi } from 'vitest';
import { InputManager } from '../../../src/lib/input/input-manager';

it('carries held movement across a covered stage change without pressing jump again', () => {
	vi.stubGlobal('navigator', { getGamepads: () => [] });
	const config = { p1: { includeDefaults: false, key: { ArrowRight: ['axes.Right'], z: ['buttons.A'] } } };
	const input = new InputManager(config);
	try {
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z' }));
		expect(input.getInputs(1 / 60).p1.buttons.A.pressed).toBe(true);
		input.configure(config, true);
		const next = input.getInputs(1 / 60).p1;
		expect(next.axes.Horizontal.value).toBe(1);
		expect(next.buttons.A.pressed).toBe(false);
		window.dispatchEvent(new KeyboardEvent('keyup', { key: 'z' }));
		expect(input.getInputs(1 / 60).p1.buttons.A.released).toBe(true);
		input.configure(config);
		expect(input.getInputs(1 / 60).p1.axes.Horizontal.value).toBe(0);
	} finally {
		input.dispose();
		vi.unstubAllGlobals();
	}
});
