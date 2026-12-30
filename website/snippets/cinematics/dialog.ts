import { createDialog, createDialogTrigger, type DialogDefinition, type DialogElement } from '@zylem/game-lib/cinematics';
import { createGame, createStage } from '@zylem/game-lib/core';
import { createSphere, createZone } from '@zylem/game-lib/entity';

const radio: DialogDefinition = {
	x: 32, y: 224, width: 576, height: 112,
	fill: '#11203c',
	transitionIn: { type: 'slideDown', duration: 0.2, easing: 'easeOut' },
	transitionOut: { type: 'fade', duration: 0.15 },
	elements: [
		{
			id: 'line', kind: 'text', text: 'Can you hear me?', charactersPerSecond: 24,
			x: 20, y: 18, width: 520, height: 40,
		},
		{
			id: 'reply', kind: 'button', label: 'Loud and clear', action: 'answer',
			x: 380, y: 62, width: 176, height: 32,
			transitionIn: { type: 'fade', duration: 0.2, delay: 0.6 },
			transitionOut: { type: 'slideRight', duration: 0.1 },
		},
	],
};

export function openRadio(container: HTMLElement) {
	const dialog = createDialog(radio, {
		container,
		onAction(action) {
			if (action === 'answer') void dialog.close();
		},
	});
	return dialog;
}

function page(text: string, ...buttons: DialogElement[]): DialogDefinition {
	return {
		x: 80, y: 240, width: 480, height: 96,
		elements: [
			{ id: 'line', kind: 'text', text, charactersPerSecond: 24, x: 16, y: 14, width: 440, height: 30 },
			...buttons,
		],
	};
}

const stage = createStage({ gravity: { x: 0, y: -9.8, z: 0 } });
const trigger = createDialogTrigger(stage, {
	start: 'call',
	nodes: {
		call: { dialog: page('Incoming transmission.'), next: 'offer' },
		offer: {
			dialog: page('Do you need directions?',
				{ id: 'yes', kind: 'button', label: 'Yes', action: 'guide', x: 16, y: 50, width: 96, height: 32 },
				{ id: 'no', kind: 'button', label: 'No', action: 'hangUp', x: 124, y: 50, width: 96, height: 32 },
			),
			choices: { guide: 'route', hangUp: null },
		},
		route: { dialog: page('Follow the lights to the pier.') },
	},
});

const zone = createZone({ position: [0, 0, 0], size: [2, 2, 2] });
zone.onEnter(({ visitor }) => {
	if (visitor.options.name === 'player') trigger.open();
});
stage.add(zone, createSphere({ name: 'player', position: [0, 4, 0] }));
stage.onUpdate(({ inputs }) => {
	if (inputs.p1.buttons.A.pressed) trigger.advance();
});
void createGame(stage).start();
