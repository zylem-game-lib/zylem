import { Value } from '@sinclair/typebox/value';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stage } from '../../../src/lib/stage/stage';
import { DialogDefinitionSchema, type DialogDefinition, type DialogElement } from '../../../src/lib/cinematics/dialog-definition';
import { createDialogTrigger, type DialogTree } from '../../../src/lib/cinematics/dialog-trigger';

function stageStub() {
	const container = document.createElement('div');
	document.body.append(container);
	const canvas = document.createElement('canvas');
	container.append(canvas);
	const dispatch = vi.fn();
	let destroy = () => {};
	const stage = {
		wrappedStage: {
			rendererManager: { getDomElement: () => canvas },
			wrapperRef: { dispatch },
		},
		onDestroy(callback: () => void) { destroy = callback; },
	} as unknown as Stage;
	return { stage, canvas, container, dispatch, unload: () => destroy() };
}

const button: DialogElement = {
	id: 'go', kind: 'button', label: 'Continue', action: 'advance',
	x: 180, y: 40, width: 28, height: 28,
	art: { kind: 'image', src: '/pointer.png' },
};

function panel(text: string, ...buttons: DialogElement[]): DialogDefinition {
	return {
		x: 80, y: 240, width: 240, height: 80,
		transitionOut: { type: 'fade', duration: 0.2 },
		elements: [
			{ id: 'line', kind: 'text', text, charactersPerSecond: 20, x: 8, y: 8, width: 220, height: 24 },
			...buttons,
		],
	};
}

const tree: DialogTree = {
	start: 'call',
	nodes: {
		call: { dialog: panel('Hello'), next: 'reply' },
		reply: { dialog: panel('Goodbye', button) },
	},
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
	vi.useRealTimers();
	document.body.replaceChildren();
});

describe('stage dialog triggers', () => {
	it('reads a fresh source once per opening and ignores blocked attempts', async () => {
		const { stage, canvas, container, unload } = stageStub();
		let solo = false;
		const source = vi.fn(() => solo ? panel('Solo') : tree);
		const trigger = createDialogTrigger(stage, source);
		canvas.remove();
		expect(trigger.open()).toBe(false);
		expect(source).not.toHaveBeenCalled();
		container.append(canvas);
		expect(trigger.open()).toBe(true);
		expect(trigger.open()).toBe(false);
		solo = true;
		trigger.advance();
		expect(container.textContent).toContain('Hello');
		trigger.advance();
		await vi.advanceTimersByTimeAsync(700);
		expect(container.textContent).toContain('Goodbye');
		trigger.close();
		await vi.advanceTimersByTimeAsync(300);
		expect(trigger.active).toBe(false);
		expect(trigger.open()).toBe(false);
		expect(source).toHaveBeenCalledTimes(1);

		unload();
		expect(trigger.open()).toBe(true);
		trigger.advance();
		expect(container.textContent).toContain('Solo');
		expect(source).toHaveBeenCalledTimes(2);
		unload();
	});

	it('validates generated links on open without consuming a failed attempt', () => {
		const { stage } = stageStub();
		const source = vi.fn(() => tree);
		source.mockReturnValueOnce({ start: 'missing', nodes: {} });
		const trigger = createDialogTrigger(stage, source);
		expect(() => trigger.open()).toThrow('missing');
		expect(trigger.active).toBe(false);
		expect(trigger.open()).toBe(true);
		trigger.reset();
	});

	it('reveals typing first, follows links and ignores duplicate entry and advance during exits', async () => {
		const { stage, container } = stageStub();
		const trigger = createDialogTrigger(stage, tree);
		expect(trigger.advance()).toBe(false);
		expect(trigger.open()).toBe(true);
		expect(trigger.open()).toBe(false);
		const next = container.querySelector<HTMLButtonElement>('button[aria-label=Next]')!;
		next.click();
		expect(container.textContent).toContain('Hello');
		next.click();
		trigger.advance();
		await vi.advanceTimersByTimeAsync(700);
		expect(container.textContent).toContain('Goodbye');
		expect(container.querySelectorAll('button')).toHaveLength(1);
		const close = container.querySelector<HTMLButtonElement>('button[aria-label=Continue]')!;
		expect(close.querySelector('img')?.getAttribute('src')).toBe('/pointer.png');
		expect(Value.Check(DialogDefinitionSchema, tree.nodes.reply.dialog)).toBe(true);
		close.click();
		await vi.advanceTimersByTimeAsync(300);
		expect(trigger.active).toBe(false);
		expect(container.querySelector('[data-zylem-dialog]')).toBeNull();
		expect(trigger.open()).toBe(false);
	});

	it('can close during a page change without reopening under another menu', async () => {
		const { stage, container } = stageStub();
		const trigger = createDialogTrigger(stage, tree);
		trigger.open();
		trigger.advance();
		trigger.advance();
		trigger.close();
		await vi.advanceTimersByTimeAsync(500);
		expect(container.querySelector('[data-zylem-dialog]')).toBeNull();
		expect(trigger.active).toBe(false);
		expect(trigger.open()).toBe(false);
	});

	it('does not consume the trigger before a canvas mounts and re-arms on stage teardown', async () => {
		const { stage, container, canvas, unload } = stageStub();
		const trigger = createDialogTrigger(stage, tree);
		canvas.remove();
		expect(trigger.open()).toBe(false);
		container.append(canvas);
		expect(trigger.open()).toBe(true);
		trigger.advance();
		trigger.advance();
		unload();
		expect(trigger.active).toBe(false);
		expect(trigger.open()).toBe(true);
		await vi.advanceTimersByTimeAsync(800);
		expect(container.textContent).toContain('Hello');
		expect(container.querySelectorAll('[data-zylem-dialog]')).toHaveLength(1);
		unload();
		expect(container.querySelector('[data-zylem-dialog]')).toBeNull();
	});

	it('waits for required choices, forwards unrelated actions, and permits repeat visits', async () => {
		const { stage, container, dispatch } = stageStub();
		const trigger = createDialogTrigger(stage, {
			start: 'question',
			nodes: {
				question: {
					dialog: panel('Ready?',
						{ ...button, id: 'hint', action: 'hint' },
						{ ...button, id: 'yes', action: 'accept' },
						{ ...button, id: 'no', action: 'decline' }
					),
					choices: { accept: 'answer', decline: null },
				},
				answer: { dialog: panel('Go!') },
			},
		}, { once: false, indicator: { kind: 'image', src: '/check.png' } });
		trigger.open();
		trigger.advance();
		trigger.advance();
		await vi.advanceTimersByTimeAsync(300);
		expect(container.textContent).toBe('Ready?');
		expect(container.querySelectorAll('button')).toHaveLength(3);
		const click = (id: string) => container.querySelector<HTMLButtonElement>(`[data-dialog-element="${id}"]`)!.click();
		click('hint');
		expect(dispatch).toHaveBeenCalledWith('hint', { dialogId: 'question', elementId: 'hint' });
		click('yes');
		await vi.advanceTimersByTimeAsync(500);
		expect(container.textContent).toBe('Go!');
		expect(container.querySelector('button[aria-label=Close] img')?.getAttribute('src')).toBe('/check.png');
		trigger.close();
		await vi.advanceTimersByTimeAsync(300);
		expect(trigger.open()).toBe(true);
		click('no');
		await vi.advanceTimersByTimeAsync(300);
		expect(trigger.active).toBe(false);
	});

	it('supports a single panel without an indicator and rejects dangling links', () => {
		const { stage, container } = stageStub();
		const trigger = createDialogTrigger(stage, panel('Hello'), { indicator: false });
		trigger.open();
		expect(container.querySelector('button')).toBeNull();
		trigger.reset();
		expect(trigger.open()).toBe(true);
		trigger.reset();
		expect(() => createDialogTrigger(stage, {
			start: 'call', nodes: { call: { dialog: panel('Hi'), next: 'missing' } },
		})).toThrow('missing');
	});
});
