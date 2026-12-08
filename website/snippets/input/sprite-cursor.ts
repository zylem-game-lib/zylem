import { createGame, createStage } from '@zylem/game-lib/core';

const harbor = createStage({ input: { cursor: { hover: '/ui/harbor-hand.png' } } });
const game = createGame({
	input: {
		cursor: {
			default: '/ui/arrow.png',
			hover: '/ui/hand.png',
			pressed: '/ui/grab.png',
			aim: { file: '/ui/reticle.png', hotspot: [12, 12] },
		},
	},
}, harbor);

export function setAiming(aiming: boolean) {
	harbor.setCursorState(aiming ? 'aim' : null);
}

await game.start();
