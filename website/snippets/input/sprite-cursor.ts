import { createGame, createStage } from '@zylem/game-lib/core';

const harbor = createStage({ input: { cursor: { hover: '/ui/harbor-hand.png' } } });
const game = createGame({
	input: {
		cursor: {
			default: '/ui/arrow.png',
			hover: '/ui/hand.png',
			pressed: '/ui/grab.png',
			loading: {
				sheet: '/ui/spinner.png',
				frames: [[0, 0, 32, 32], [32, 0, 32, 32], [64, 0, 32, 32], [96, 0, 32, 32]],
				size: [24, 24],
				hotspot: [12, 12],
				frameMs: 90,
			},
			aim: { file: '/ui/reticle.png', hotspot: [12, 12] },
		},
	},
}, harbor);

export function setAiming(aiming: boolean) {
	harbor.setCursorState(aiming ? 'aim' : null);
}

await game.start();
