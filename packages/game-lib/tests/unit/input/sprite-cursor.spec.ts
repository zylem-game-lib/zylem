import { Value } from '@sinclair/typebox/value';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mergeInputConfigs } from '@zylem/game-lib/input';
import { GameConfigJsonSchema, GameInputConfigSchema, StageConfigJsonSchema } from '../../../src/lib/core/json-schemas';
import { debugState } from '../../../src/lib/debug/debug-state';
import { SpriteCursor } from '../../../src/lib/input/sprite-cursor';

let canvas: HTMLCanvasElement;
let overlay: HTMLDivElement;
let cursor: SpriteCursor;
let loads: HTMLImageElement[];

beforeEach(() => {
	canvas = document.createElement('canvas');
	canvas.style.setProperty('cursor', 'crosshair', 'important');
	overlay = document.createElement('div');
	document.body.append(canvas, overlay);
	vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 30, 400, 200));
	Object.defineProperties(overlay, { offsetWidth: { value: 200 }, offsetHeight: { value: 100 } });
	cursor = new SpriteCursor(canvas, overlay);
	loads = [];
	vi.spyOn(HTMLImageElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLImageElement, file: string) {
		this.setAttribute('src', file);
		loads.push(this);
	});
});

afterEach(() => {
	cursor.dispose();
	debugState.tool = 'none';
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

function finish(file: string, success = true) {
	const image = loads.findLast(image => image.getAttribute('src') === file)!;
	Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: success ? 16 : 0 } });
	image.dispatchEvent(new Event(success ? 'load' : 'error'));
}

function point(type = 'pointermove', buttons = 0, pointerType = 'mouse') {
	canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: 80, clientY: 62, buttons, pointerType }));
}

const shown = () => overlay.querySelector('img')?.getAttribute('src') ?? null;

it('draws a loaded sprite at its hotspot and restores the original cursor outside the canvas', () => {
	cursor.configure({ default: { file: 'arrow.png', hotspot: [3, 4] } });
	point();
	expect(shown()).toBeNull();
	expect(canvas.style.cursor).toBe('crosshair');
	finish('arrow.png');
	const image = overlay.querySelector('img')!;
	expect(image.style.transform).toBe('translate(17px, 12px)');
	expect(image.style.pointerEvents).toBe('none');
	expect(canvas.style.cursor).toBe('none');
	point('pointerleave');
	expect(shown()).toBeNull();
	expect(canvas.style.cursor).toBe('crosshair');
	expect(canvas.style.getPropertyPriority('cursor')).toBe('important');
});

it('resolves named, pressed, hover and default states without consuming gameplay input', () => {
	cursor.configure({ default: 'arrow', hover: 'hand', pressed: 'fist', aim: 'sight' });
	for (const file of ['arrow', 'hand', 'fist', 'sight']) finish(file);
	point();
	expect(shown()).toBe('arrow');
	cursor.setState(null, true);
	expect(shown()).toBe('hand');
	const click = vi.fn((event: Event) => event.stopImmediatePropagation());
	canvas.addEventListener('pointerdown', click, true);
	point('pointerdown', 1);
	expect(click).toHaveBeenCalledOnce();
	expect(shown()).toBe('fist');
	cursor.setState('aim', true);
	expect(shown()).toBe('sight');
	cursor.setState('unknown', true);
	expect(shown()).toBe('fist');
	point('pointerup');
	expect(shown()).toBe('hand');
	cursor.setState(null, false);
	expect(shown()).toBe('arrow');
});

it('keeps a usable pointer through failed images, late loads and stage overrides at rest', () => {
	cursor.configure({ default: 'base', hover: 'slow', pressed: 'broken' });
	finish('base');
	cursor.setState(null, true);
	point('pointerdown', 1);
	finish('broken', false);
	expect(shown()).toBe('base');
	cursor.configure({ default: 'base', hover: 'shop' });
	finish('slow');
	expect(shown()).toBe('base');
	finish('shop');
	expect(shown()).toBe('shop');
	expect(loads.filter(img => img.getAttribute('src') === 'base')).toHaveLength(1);
	cursor.configure(false);
	expect(shown()).toBeNull();
	expect(canvas.style.cursor).toBe('crosshair');
	cursor.configure({ default: 'base' });
	finish('base');
	expect(shown()).toBe('base');
});

it('yields to editor tools, touch, cancellation, blur, pointer lock and disposal', () => {
	cursor.configure({ default: 'arrow' });
	finish('arrow');
	point();
	debugState.tool = 'select';
	cursor.setState(null, false);
	expect(shown()).toBeNull();
	debugState.tool = 'none';
	cursor.setState(null, false);
	expect(shown()).toBe('arrow');
	point('pointerdown', 1, 'touch');
	expect(shown()).toBeNull();
	point();
	point('pointercancel');
	expect(shown()).toBeNull();
	point();
	window.dispatchEvent(new Event('blur'));
	expect(shown()).toBeNull();
	Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: canvas });
	try {
		document.dispatchEvent(new Event('pointerlockchange'));
		point();
		expect(shown()).toBeNull();
	} finally {
		Reflect.deleteProperty(document, 'pointerLockElement');
	}
	point();
	expect(shown()).toBe('arrow');
	cursor.dispose();
	point();
	expect(shown()).toBeNull();
	expect(canvas.style.cursor).toBe('crosshair');
});

it('composes game and stage input per state and validates their serializable configuration', () => {
	const game = { cursor: { default: 'arrow', hover: 'hand' }, p1: { mouse: { wheel: true } } };
	const stage = { cursor: { hover: { file: 'shop', hotspot: [2, 7] as const } } };
	const merged = mergeInputConfigs(game, stage);
	expect(merged.cursor).toEqual({ default: 'arrow', ...stage.cursor });
	expect(merged.p1?.mouse?.wheel).toBe(true);
	expect(game.cursor.hover).toBe('hand');
	expect(mergeInputConfigs(game, { cursor: false }).cursor).toBe(false);
	expect(mergeInputConfigs(game, { cursor: false }, stage).cursor).toEqual(stage.cursor);
	expect(Value.Check(GameInputConfigSchema, merged)).toBe(true);
	for (const schema of [GameConfigJsonSchema, StageConfigJsonSchema]) {
		expect(Value.Check(schema, { input: merged })).toBe(true);
		expect(Value.Check(schema, { input: { cursor: false } })).toBe(true);
		expect(Value.Check(schema, { input: { cursor: { aim: { file: 'aim', hotspot: [1] } } } })).toBe(false);
		expect(Value.Check(schema, { input: { p1: { mouse: { wheel: 'yes' } } } })).toBe(false);
	}
});
