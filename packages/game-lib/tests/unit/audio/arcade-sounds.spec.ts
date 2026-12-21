import { afterEach, describe, expect, it, vi } from 'vitest';
import { pingPongBeep } from '../../../src/lib/sounds/ping-pong-sound';
import { ricochetSound } from '../../../src/lib/sounds/ricochet-sound';

describe.each([pingPongBeep, ricochetSound])('%s volume', (play) => {
	afterEach(() => vi.unstubAllGlobals());

	it('avoids allocating an audio context for muted effects', () => {
		const context = vi.fn();
		vi.stubGlobal('AudioContext', context);
		play(undefined, undefined, 0);
		expect(context).not.toHaveBeenCalled();
	});

	it('scales both ends of the envelope and closes the context after the tone', () => {
		const gain = { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
		const oscillator = {
			frequency: { value: 0 }, connect: vi.fn(), start: vi.fn(), stop: vi.fn(),
			onended: undefined as (() => void) | undefined,
		};
		const close = vi.fn();
		vi.stubGlobal('AudioContext', class {
			currentTime = 1;
			createGain = () => ({ gain, connect: vi.fn() });
			createOscillator = () => oscillator;
			close = close;
		});

		play(400, 0.1, 0.5);
		expect(gain.setValueAtTime).toHaveBeenCalledWith(0.025, 1);
		expect(gain.exponentialRampToValueAtTime).toHaveBeenCalledWith(0.0005, 1.1);
		expect(close).not.toHaveBeenCalled();
		oscillator.onended?.();
		expect(close).toHaveBeenCalledOnce();
		play();
		play(400, 0.1, 2);
		expect(gain.setValueAtTime.mock.calls.slice(1)).toEqual([[0.05, 1], [0.05, 1]]);
	});
});
