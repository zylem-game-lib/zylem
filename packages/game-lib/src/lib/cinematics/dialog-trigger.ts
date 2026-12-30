import type { Stage } from '../stage/stage';
import { createDialog, type Dialog } from './dialog';
import type { DialogArt, DialogDefinition } from './dialog-definition';
import { createStageCutsceneHost } from './stage-host';

export interface DialogNode {
	dialog: DialogDefinition;
	/** Destination for the advance button. A leaf closes on advance. */
	next?: string;
	/** Maps button actions to node IDs. A null destination ends the conversation. */
	choices?: Record<string, string | null>;
}

export interface DialogTree {
	start: string;
	nodes: Record<string, DialogNode>;
}

export interface DialogTriggerOptions {
	/** Defaults to one opening per stage visit. */
	once?: boolean;
	/** Replace the default chevron with artwork, or hide it for custom controls. */
	indicator?: DialogArt | false;
	/** Called for each page after it mounts, for styling or focus. */
	onShow?: (element: HTMLElement, viewport: HTMLElement) => void;
}

export interface DialogTrigger {
	readonly active: boolean;
	/** Returns false if already open, already used, or the stage is not ready. */
	open(): boolean;
	/** Reveals typing, follows the next link or closes a leaf. Returns true if consumed. */
	advance(): boolean;
	close(): void;
	/** Immediately removes the active page and re-arms the trigger. */
	reset(): void;
}

function prepareTree(source: DialogDefinition | DialogTree) {
	const tree: DialogTree = 'nodes' in source
		? source
		: { start: 'start', nodes: { start: { dialog: source } } };
	const nodes = new Map(Object.entries(tree.nodes));
	function lookup(id: string) {
		const node = nodes.get(id);
		if (!node) throw new Error(`Unknown dialog node "${id}"`);
		return node;
	}
	lookup(tree.start);
	for (const node of nodes.values()) {
		if (node.next !== undefined) lookup(node.next);
		for (const destination of Object.values(node.choices ?? {})) {
			if (destination !== null) lookup(destination);
		}
	}
	return { start: tree.start, lookup };
}

/**
 * Create once while configuring a stage. Call `open()` from a zone's onEnter
 * or any gameplay event. A button with action `advance` replaces the built-in
 * indicator. Other actions follow choice links or dispatch to the stage.
 *
 * Pass a factory to build the conversation from current game state, such as
 * the players entering a stage. It runs once per accepted `open()` after the
 * stage is ready. Every page in that conversation uses the same result.
 */
export function createDialogTrigger(
	stage: Stage,
	source: DialogDefinition | DialogTree | (() => DialogDefinition | DialogTree),
	options: DialogTriggerOptions = {}
): DialogTrigger {
	let tree = typeof source === 'function' ? undefined : prepareTree(source);
	const host = createStageCutsceneHost(stage);
	let current: Dialog | undefined;
	let page: DialogNode;
	let pending: string | null | undefined;
	let used = false;

	function show(id?: string) {
		const target = host.dialogTarget?.();
		if (!target) return false;
		if (id === undefined && typeof source === 'function') tree = prepareTree(source());
		if (!tree) return false;
		id ??= tree.start;
		page = tree.lookup(id);
		const definition = withIndicator(page, options.indicator);
		current = createDialog(definition, {
			...target,
			onAction(action, elementId) {
				if (action === 'advance') advance();
				else if (page.choices && Object.hasOwn(page.choices, action)) moveTo(page.choices[action]);
				else host.dispatch?.(action, { dialogId: id, elementId });
			},
		});
		used = true;
		if (definition !== page.dialog && !options.indicator) {
			const button = current.element.lastElementChild!;
			button.setAttribute('aria-label', page.next === undefined ? 'Close' : 'Next');
		}
		options.onShow?.(current.element, target.viewport ?? target.container);
		return true;
	}

	function moveTo(destination?: string | null) {
		const outgoing = current;
		if (!outgoing) return;
		// An explicit close can cancel an upcoming page while the current one exits.
		pending = destination;
		if (outgoing.element.inert) return;
		void outgoing.close().then(() => {
			// The stage may have been unloaded or restarted during the exit animation.
			if (current !== outgoing) return;
			current = undefined;
			if (pending != null) show(pending);
		});
	}

	function advance() {
		if (!current) return false;
		if (current.element.inert) return true;
		if (current.typing) current.reveal();
		else if (!requiresChoice(page)) moveTo(page.next);
		return true;
	}

	function reset() {
		current?.dispose();
		current = undefined;
		used = false;
	}
	stage.onDestroy(reset);

	return {
		get active() {
			return !!current;
		},
		open: () => !current && (!used || options.once === false) && show(),
		advance,
		close: () => moveTo(),
		reset,
	};
}

function requiresChoice(node: DialogNode) {
	return node.next === undefined && !!node.choices && Object.keys(node.choices).length > 0;
}

function withIndicator(node: DialogNode, art?: DialogArt | false): DialogDefinition {
	const panel = node.dialog;
	if (
		art === false || requiresChoice(node) ||
		panel.elements.some((item) => item.kind === 'button' && item.action === 'advance')
	) return panel;

	const inset = panel.frameSize ?? 8;
	const size = Math.min(28, panel.height - 2 * inset, panel.width - 2 * inset);
	if (size <= 0) return panel;
	const last = node.next === undefined;
	return {
		...panel,
		elements: [
			...panel.elements,
			{
				id: 'advance', kind: 'button', action: 'advance',
				label: art ? (last ? 'Close' : 'Next') : (last ? '✓' : '❯'),
				art, fill: 'transparent', color: '#ffda65', fontSize: size * 0.7,
				x: panel.width - inset - size, y: panel.height - inset - size,
				width: size, height: size,
			},
		],
	};
}
