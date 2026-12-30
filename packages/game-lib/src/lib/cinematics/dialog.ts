import type { Object3D } from 'three';
import { mountDialogArt } from './dialog-art';
import {
	DIALOG_HEIGHT,
	DIALOG_WIDTH,
	type DialogArt,
	type DialogDefinition,
	type DialogSurface,
	type DialogTransition,
} from './dialog-definition';
import { easeValue } from './easing';

export interface DialogOptions {
	/** A positioned HTML element that covers the game. */
	container: HTMLElement;
	/** Optional game canvas inside the container, for letterboxed viewports. */
	viewport?: HTMLCanvasElement;
	resolveObject?: (src: string) => Object3D | undefined;
	onAction?: (action: string, elementId: string) => void;
}

export interface Dialog {
	readonly element: HTMLElement;
	/** True until all typewriter text has appeared. */
	readonly typing: boolean;
	reveal(): void;
	/** Plays exit transitions and then removes the dialog. Safe to call twice. */
	close(): Promise<void>;
	/** Removes the dialog immediately, including during an exit. */
	dispose(): void;
}

type Motion = Pick<DialogDefinition, 'transitionIn' | 'transitionOut'>;
type Box = Pick<DialogDefinition, 'x' | 'y' | 'width' | 'height'>;

function duration(transition?: DialogTransition): number {
	return transition ? transition.duration + (transition.delay ?? 0) : 0;
}

function progress(transition: DialogTransition, time: number): number {
	const elapsed = time - (transition.delay ?? 0);
	if (elapsed < 0) return 0;
	return transition.duration === 0
		? 1
		: easeValue(transition.easing ?? 'linear', elapsed / transition.duration);
}

function transform(type: DialogTransition['type'], amount: number): string {
	if (!amount || type === 'fade') return '';
	const offset = 32 * amount;
	switch (type) {
		case 'scale':
			return `scale(${1 - amount})`;
		case 'slideLeft':
			return `translateX(-${offset}px)`;
		case 'slideRight':
			return `translateX(${offset}px)`;
		case 'slideUp':
			return `translateY(-${offset}px)`;
		case 'slideDown':
			return `translateY(${offset}px)`;
	}
}

/**
 * All motion is sampled from one clock. A seek can reconstruct the entire
 * view without playing an animation, firing an action, or waiting for a timer.
 */
export function mountDialog(definition: DialogDefinition, options: DialogOptions, order = 0) {
	const { container, viewport } = options;
	const doc = container.ownerDocument;
	const layer = doc.createElement('div');
	layer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none';
	layer.style.zIndex = String(10 + order);
	const design = doc.createElement('div');
	design.style.cssText = 'position:absolute;transform-origin:0 0';
	design.style.width = `${DIALOG_WIDTH}px`;
	design.style.height = `${DIALOG_HEIGHT}px`;
	layer.append(design);
	container.append(layer);

	const resize = () => {
		const target = viewport ?? container;
		const width = target.clientWidth;
		const height = target.clientHeight;
		const scale = Math.min(width / DIALOG_WIDTH, height / DIALOG_HEIGHT);
		design.style.left = `${(viewport?.offsetLeft ?? 0) + (width - DIALOG_WIDTH * scale) / 2}px`;
		design.style.top = `${(viewport?.offsetTop ?? 0) + (height - DIALOG_HEIGHT * scale) / 2}px`;
		design.style.transform = `scale(${scale})`;
	};
	const observer = new ResizeObserver(resize);
	observer.observe(container);
	if (viewport) observer.observe(viewport);
	resize();

	let enterDuration = 0;
	let exitDuration = 0;
	let animated = false;
	let typing = false;
	const samples: Array<(time: number, remaining: number, revealed: boolean) => void> = [];
	const artViews: ReturnType<typeof mountDialogArt>[] = [];

	function box(parent: HTMLElement, rect: Box, motion: Motion, tag: 'div' | 'button' = 'div') {
		const node = doc.createElement(tag);
		node.style.cssText =
			'position:absolute;box-sizing:border-box;margin:0;padding:0;border:0;overflow:hidden';
		node.style.left = `${rect.x}px`;
		node.style.top = `${rect.y}px`;
		node.style.width = `${rect.width}px`;
		node.style.height = `${rect.height}px`;
		parent.append(node);
		const { transitionIn: enter, transitionOut: exit } = motion;
		if (enter || exit) {
			enterDuration = Math.max(enterDuration, duration(enter));
			exitDuration = Math.max(exitDuration, duration(exit));
			let lastIn = -1;
			let lastOut = -1;
			samples.push((time, remaining) => {
				const incoming = enter ? 1 - progress(enter, time) : 0;
				// A panel exits last so a longer child animation stays visible.
				const span = parent === design ? duration(exit) : exitDuration;
				const outgoing = exit ? progress(exit, span - remaining) : 0;
				if (incoming === lastIn && outgoing === lastOut) return;
				lastIn = incoming;
				lastOut = outgoing;
				node.style.opacity = String((1 - incoming) * (1 - outgoing));
				node.style.transform = [
					enter && transform(enter.type, incoming),
					exit && transform(exit.type, outgoing),
				]
					.filter(Boolean)
					.join(' ');
				node.style.visibility = incoming === 1 || outgoing === 1 ? 'hidden' : '';
			});
		}
		return node;
	}

	function art(node: HTMLElement, source: DialogArt) {
		const view = mountDialogArt(node, source, options.resolveObject);
		artViews.push(view);
		if (source.kind === 'sprite' && source.fps && (source.frames ?? 1) > 1) {
			animated = true;
			samples.push((time) => view.update(time));
		}
	}

	const element = box(design, definition, definition);
	element.dataset.zylemDialog = '';
	element.setAttribute('role', 'group');
	element.style.backgroundColor = definition.fill ?? '#11203c';

	function surface(
		name: string,
		part: DialogSurface | undefined,
		x: number,
		y: number,
		width: number,
		height: number
	) {
		if (!part || width <= 0 || height <= 0) return;
		const node = box(element, { x, y, width, height }, part);
		node.dataset.dialogSurface = name;
		art(node, part.art);
	}

	const { width: w, height: h, borders, corners } = definition;
	const s = Math.min(definition.frameSize ?? 8, w / 2, h / 2);
	surface('background', definition.background, 0, 0, w, h);
	surface('top', borders?.top, 0, 0, w, s);
	surface('bottom', borders?.bottom, 0, h - s, w, s);
	surface('left', borders?.left, 0, 0, s, h);
	surface('right', borders?.right, w - s, 0, s, h);
	surface('topLeft', corners?.topLeft, 0, 0, s, s);
	surface('topRight', corners?.topRight, w - s, 0, s, s);
	surface('bottomLeft', corners?.bottomLeft, 0, h - s, s, s);
	surface('bottomRight', corners?.bottomRight, w - s, h - s, s, s);

	for (const item of definition.elements) {
		const node = box(element, item, item, item.kind === 'button' ? 'button' : 'div');
		node.dataset.dialogElement = item.id;
		if (item.kind === 'image' || item.kind === 'icon') {
			art(node, item.art);
			if (item.alt) {
				node.setAttribute('role', 'img');
				node.setAttribute('aria-label', item.alt);
			}
			continue;
		}
		node.style.fontFamily = item.fontFamily ?? 'monospace';
		node.style.fontSize = `${item.fontSize ?? 16}px`;
		node.style.lineHeight = '1.25';
		node.style.color = item.color ?? '#ffffff';
		if (item.kind === 'button') {
			node.setAttribute('type', 'button');
			node.style.pointerEvents = 'auto';
			node.style.cursor = 'pointer';
			node.style.backgroundColor = item.fill ?? (item.art ? 'transparent' : '#235491');
			if (item.art) {
				node.setAttribute('aria-label', item.label);
				art(node, item.art);
			} else {
				node.textContent = item.label;
			}
			// Preserve the native click without also pressing a gameplay button.
			node.onkeydown = (event) => {
				if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
			};
			node.onclick = (event) => {
				event.stopPropagation();
				if (!element.inert && item.action) options.onAction?.(item.action, item.id);
			};
			continue;
		}
		node.style.whiteSpace = 'pre-wrap';
		node.style.overflowWrap = 'anywhere';
		node.style.textAlign = item.align ?? 'left';
		const speed = item.charactersPerSecond;
		if (!speed) {
			node.textContent = item.text;
			continue;
		}
		const characters = Array.from(item.text);
		const delay = item.transitionIn?.delay ?? 0;
		let shown = -1;
		samples.push((time, _remaining, revealed) => {
			const count = revealed
				? characters.length
				: Math.min(characters.length, Math.floor(Math.max(0, time - delay) * speed));
			if (count < characters.length) typing = true;
			if (shown === count) return;
			shown = count;
			node.textContent = characters.slice(0, count).join('');
		});
	}

	return {
		element,
		exitDuration,
		get typing() {
			return typing;
		},
		sample(time: number, remaining = Infinity, revealed = false) {
			typing = false;
			for (const sample of samples) sample(time, remaining, revealed);
			return animated || typing || time < enterDuration;
		},
		dispose() {
			element.inert = true;
			observer.disconnect();
			for (const view of artViews) view.dispose();
			layer.remove();
		},
	};
}

/** Opens a standalone dialog and advances it until closed. */
export function createDialog(definition: DialogDefinition, options: DialogOptions): Dialog {
	const view = mountDialog(definition, options);
	const start = performance.now();
	let end = Infinity;
	let frame = 0;
	let revealed = false;
	let disposed = false;
	let resolveClose: () => void;
	const closed = new Promise<void>((resolve) => {
		resolveClose = resolve;
	});

	function dispose() {
		if (disposed) return;
		disposed = true;
		cancelAnimationFrame(frame);
		view.dispose();
		resolveClose();
	}

	function draw() {
		if (disposed) return;
		const now = performance.now();
		if (now >= end) return dispose();
		const active = view.sample((now - start) / 1000, (end - now) / 1000, revealed);
		if (active || end !== Infinity) frame = requestAnimationFrame(draw);
	}

	draw();
	return {
		element: view.element,
		get typing() {
			return !disposed && view.typing;
		},
		reveal() {
			revealed = true;
			cancelAnimationFrame(frame);
			draw();
		},
		close() {
			if (!disposed && end === Infinity) {
				view.element.inert = true;
				end = performance.now() + view.exitDuration * 1000;
				cancelAnimationFrame(frame);
				draw();
			}
			return closed;
		},
		dispose,
	};
}
