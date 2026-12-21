import { OrthographicCamera, Vector2 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { breezeFonts, createFont, desktopFonts } from '@zylem/game-lib/fonts';
import { createText } from '../../../src/lib/entities/text';

describe('custom text fonts', () => {
	const load = vi.fn<() => Promise<void>>();
	const add = vi.fn();
	const draws: Array<[string, string]> = [];
	const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');

	beforeEach(() => {
		load.mockReset().mockResolvedValue(undefined);
		add.mockClear();
		draws.length = 0;
		vi.stubGlobal('FontFace', class {
			constructor(readonly family: string, readonly source: string) {}
			load = load;
		});
		Object.defineProperty(document, 'fonts', { configurable: true, value: { add } });
		// Report different advances for the fallback and the loaded face.
		const context = document.createElement('canvas').getContext('2d')!;
		context.measureText = text => ({
			width: text.length * (context.font.includes('HUD Face') ? 12 : 8),
		}) as TextMetrics;
		context.fillText = text => draws.push([text, context.font]);
		const canvas: { getContext(type: '2d'): CanvasRenderingContext2D | null } = HTMLCanvasElement.prototype;
		vi.spyOn(canvas, 'getContext').mockReturnValue(context);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
		else Reflect.deleteProperty(document, 'fonts');
	});

	it('shares the Breeze and Pop faces between the v4 and desktop preset names', async () => {
		expect(desktopFonts).toBe(breezeFonts);
		const faces = [breezeFonts.display, breezeFonts.text, breezeFonts.displayColor, breezeFonts.textColor];
		await Promise.all(faces.map(face => face.load()));
		expect(add.mock.calls.map(([face]) => face.family)).toEqual([
			'Zylem Breeze', 'Zylem Pop', 'Zylem Breeze Color', 'Zylem Pop Color',
		]);
		for (const face of faces) {
			expect(face.src.endsWith('/assets/' + face.family.replaceAll(' ', '') + '.woff2')).toBe(true);
		}
	});

	it('loads once across cloned labels and remeasures the current score at its anchor', async () => {
		const font = createFont({ family: 'HUD Face', src: '/my score.woff2', weight: 700 });
		const text = createText({
			text: '0', font, fontFamily: 'monospace', fontSize: 16, padding: 0,
			screenAnchor: 'top-right', screenPosition: [-10, 10],
		});
		expect(load).not.toHaveBeenCalled();
		text.create();
		text.nodeSetup({
			me: text, globals: {},
			camera: {
				camera: new OrthographicCamera(-4, 4, 3, -3, 0.1, 100),
				screenResolution: new Vector2(800, 600),
			} as any,
		});
		const clone = text.clone({ text: 'Lives' }).create();
		text.updateText('150');
		expect(draws.at(-1)).toEqual(['150', '16px monospace']);
		expect(text.getScreenRect()!.width * 800).toBeCloseTo(24);

		await font.load();
		expect(load).toHaveBeenCalledTimes(1);
		expect(add).toHaveBeenCalledTimes(1);
		expect(add).toHaveBeenCalledWith(expect.objectContaining({
			family: 'HUD Face', source: 'url("/my score.woff2")',
		}));
		expect(draws.slice(-2)).toEqual([
			['150', 'normal 700 16px "HUD Face", monospace'],
			['Lives', 'normal 700 16px "HUD Face", monospace'],
		]);
		const box = text.getScreenRect()!;
		expect(box.width * 800).toBeCloseTo(36);
		expect((box.left + box.width) * 800).toBeCloseTo(790);
		clone.updateFont();
		expect(draws.at(-1)).toEqual(['Lives', '16px monospace']);
	});

	it('uses a preloaded font on the first draw, including for world text', async () => {
		const font = createFont({ family: 'HUD Face', src: '/hud.woff2', style: 'italic' });
		await font.load();
		createText({ font, text: 'Go', fontFamily: 'serif', stickToViewport: false }).create();
		expect(draws).toEqual([['Go', 'italic 400 18px "HUD Face", serif']]);
	});

	it('ignores completed requests after switching faces or unloading the label', async () => {
		const font = createFont({ family: 'HUD Face', src: '/hud.woff2' });
		const label = createText({ font, text: 'A' }).create();
		const other = label.clone().create();
		label.updateFont();
		other.nodeDestroy({ me: other, globals: {} });
		draws.length = 0;
		await font.load();
		expect(draws).toEqual([]);
	});

	it('keeps the fallback on failure and allows retrying the same font', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		load.mockRejectedValueOnce(new Error('offline'));
		const font = createFont({ family: 'HUD Face', src: '/hud.woff2' });
		const label = createText({ font, text: 'A', fontFamily: 'serif' }).create();
		await expect(font.load()).rejects.toThrow('offline');
		expect(add).not.toHaveBeenCalled();
		label.updateText('B');
		expect(draws.at(-1)).toEqual(['B', '18px serif']);
		label.updateFont(font);
		await font.load();
		expect(draws.at(-1)).toEqual(['B', 'normal 400 18px "HUD Face", serif']);
	});
});
