import { Value } from '@sinclair/typebox/value';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	CutsceneDefinitionSchema,
	type CutsceneDefinition,
} from '../../../src/lib/cinematics/cutscene-definition';
import { createCutscenePlayer } from '../../../src/lib/cinematics/cutscene-player';
import {
	DialogDefinitionSchema,
	type DialogDefinition,
} from '../../../src/lib/cinematics/dialog-definition';
import { createDialog } from '../../../src/lib/cinematics/dialog';

const panel: DialogDefinition = {
	x: 10,
	y: 220,
	width: 620,
	height: 124,
	frameSize: 12,
	transitionIn: { type: 'slideDown', duration: 1 },
	transitionOut: { type: 'fade', duration: 0.5 },
	background: { art: { kind: 'tile', src: 'metal.png', tileWidth: 16, tileHeight: 16, index: 2 } },
	borders: {
		top: { art: { kind: 'sprite', src: 'rails.png', frameWidth: 32, frameHeight: 8, frame: 1 } },
	},
	corners: {
		bottomRight: {
			art: { kind: 'object3d', src: 'emblem' },
			transitionIn: { type: 'scale', duration: 1 },
		},
	},
	elements: [
		{
			id: 'text',
			kind: 'text',
			text: 'Hello 🌙',
			charactersPerSecond: 4,
			x: 30,
			y: 20,
			width: 220,
			height: 60,
			transitionIn: { type: 'fade', duration: 0.5, delay: 0.25 },
		},
		{
			id: 'face',
			kind: 'image',
			art: { kind: 'image', src: 'face.png' },
			alt: 'Pilot',
			x: 20,
			y: 50,
			width: 48,
			height: 48,
		},
		{
			id: 'mark',
			kind: 'icon',
			art: { kind: 'image', src: 'signal.png' },
			x: 90,
			y: 64,
			width: 16,
			height: 16,
		},
		{
			id: 'go',
			kind: 'button',
			label: 'Go',
			action: 'launch',
			x: 500,
			y: 70,
			width: 60,
			height: 30,
			transitionOut: { type: 'slideRight', duration: 1 },
		},
	],
};

function timeline(dialog = panel): CutsceneDefinition {
	return {
		id: 'intro',
		name: 'Intro',
		duration: 6,
		stage: null,
		skippable: true,
		cameras: [],
		scenes: [],
		dollies: [],
		tracks: [
			{
				kind: 'dialog',
				id: 'radio',
				name: 'Radio',
				items: [{ id: 'call', start: 1, end: 5, dialog }],
			},
		],
	};
}

function find(parent: HTMLElement, selector: string) {
	const result = parent.querySelector<HTMLElement>(selector);
	if (!result) throw new Error(`Missing dialog element ${selector}`);
	return result;
}

function setup() {
	const container = document.createElement('div');
	document.body.append(container);
	const dispatch = vi.fn();
	const resolveObject = vi.fn(() => undefined);
	const player = createCutscenePlayer(timeline(), {
		tick: 'manual',
		host: { camera: () => null, dialogTarget: () => ({ container, resolveObject }), dispatch },
	});
	return { player, container, dispatch, resolveObject };
}

afterEach(() => {
	document.body.replaceChildren();
	vi.useRealTimers();
});

describe('dialog clips', () => {
	it('validates all art and element kinds, including nested slots', () => {
		expect(Value.Check(CutsceneDefinitionSchema, timeline())).toBe(true);
		expect(
			Value.Check(DialogDefinitionSchema, {
				...panel,
				transitionOut: { type: 'fade', duration: -1 },
			})
		).toBe(false);
		expect(
			Value.Check(DialogDefinitionSchema, {
				...panel,
				corners: { topRight: { art: { kind: 'tile', src: 'x' } } },
			})
		).toBe(false);
	});

	it('samples clip boundaries, transitions and typewriter text on play, pause and reverse seek', () => {
		const { player, container, dispatch, resolveObject } = setup();
		player.play();
		expect(container.children).toHaveLength(0);
		player.update(1);
		const dialog = find(container, '[data-zylem-dialog]');
		const line = find(dialog, '[data-dialog-element=text]');
		const corner = find(dialog, '[data-dialog-surface=bottomRight]');
		const button = find(dialog, 'button');
		expect(dialog.style.opacity).toBe('0');
		expect(resolveObject).toHaveBeenCalledWith('emblem');
		expect(corner.style.left).toBe('608px');
		expect(corner.style.top).toBe('112px');
		expect(dialog.querySelector('[aria-label=Pilot] img')).toBeTruthy();
		player.update(0.5);
		expect(dialog.style.opacity).toBe('0.5');
		expect(corner.style.transform).toBe('scale(0.5)');
		expect(line.textContent).toBe('H');
		expect(line.style.opacity).toBe('0.5');
		player.pause();
		player.update(2);
		expect(line.textContent).toBe('H');
		player.seek(4.75);
		expect(line.textContent).toBe('Hello 🌙');
		expect(dialog.style.opacity).toBe('0.5');
		expect(button.style.opacity).toBe('0.25');
		player.seek(2);
		expect(line.textContent).toBe('Hel');
		expect(button.style.opacity).toBe('1');
		expect(resolveObject).toHaveBeenCalledTimes(1);
		expect(dispatch).not.toHaveBeenCalled();
		button.click();
		expect(dispatch).toHaveBeenCalledWith('launch', { dialogId: 'call', elementId: 'go' });
		player.seek(5);
		expect(container.children).toHaveLength(0);
		button.click();
		expect(dispatch).toHaveBeenCalledTimes(1);
		player.dispose();
	});

	it('refreshes a paused edit and cleans up after every transport path', () => {
		const { player, container } = setup();
		player.seek(3);
		player.setDefinition(timeline({ ...panel, elements: [] }));
		expect(container.children).toHaveLength(1);
		expect(container.textContent).toBe('');
		player.stop();
		expect(container.children).toHaveLength(0);
		player.play(2);
		player.skip();
		expect(container.children).toHaveLength(0);
		player.play(2);
		player.update(4);
		expect(container.children).toHaveLength(0);
		player.seek(2);
		expect(container.children).toHaveLength(1);
		player.dispose();
		expect(container.children).toHaveLength(0);
	});

	it('keeps keyboard activation on the button while other keys reach gameplay', () => {
		const { player, container } = setup();
		const keydown = vi.fn();
		container.addEventListener('keydown', keydown);
		player.seek(3);
		const button = find(container, 'button');
		for (const key of ['Enter', ' ', 'a']) {
			const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
			button.dispatchEvent(event);
			expect(event.defaultPrevented).toBe(false);
		}
		expect(keydown).toHaveBeenCalledTimes(1);
		expect(keydown.mock.calls[0][0].key).toBe('a');
		player.dispose();
	});

	it('lets a standalone panel reveal text, emit choices and finish its longest exit exactly once', async () => {
		vi.useFakeTimers();
		const container = document.createElement('div');
		const onAction = vi.fn();
		const dialog = createDialog(panel, { container, onAction });
		expect(dialog.typing).toBe(true);
		dialog.reveal();
		expect(dialog.typing).toBe(false);
		expect(container.textContent).toContain('Hello 🌙');
		vi.advanceTimersByTime(1200);
		const button = find(dialog.element, 'button');
		button.click();
		expect(onAction).toHaveBeenCalledWith('launch', 'go');
		const closed = dialog.close();
		expect(dialog.close()).toBe(closed);
		vi.advanceTimersByTime(600);
		expect(container.children).toHaveLength(1);
		button.click();
		expect(onAction).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(500);
		await closed;
		expect(container.children).toHaveLength(0);
		dialog.dispose();
	});
});
