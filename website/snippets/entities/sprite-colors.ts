import { createGame } from '@zylem/game-lib/core';
import { createSprite } from '@zylem/game-lib/entity';
import {
	createPaletteSwap,
	graphicsToDataURL,
	type SpriteColorShader,
} from '@zylem/game-lib/graphics';

const file = graphicsToDataURL({ width: 12, height: 12 }, [
	{ type: 'rect', x: 4, y: 1, width: 4, height: 2, fill: '#bbbbbb' },
	{ type: 'rect', x: 5, y: 3, width: 2, height: 2, fill: '#ef3848' },
	{ type: 'rect', x: 2, y: 5, width: 8, height: 6, fill: '#ef3848' },
	{ type: 'rect', x: 3, y: 6, width: 1, height: 2, fill: '#ffffff' },
]);

const green = createPaletteSwap({ '#ef3848': '#24bd74' });
const blue: SpriteColorShader = (rgb) => rgb.bgr;

const potion = createSprite({
	images: [{ name: 'potion', file, filter: 'nearest' }],
	size: [3, 3, 1],
	collision: { static: true },
	colorShader: green,
});

potion.onUpdate(({ inputs }) => {
	const { A, B, X } = inputs.p1.buttons;
	if (A.pressed) potion.setColorShader(blue);
	if (B.pressed) potion.setColorShader(null);
	if (X.pressed) potion.setColorShader(green);
});

createGame(potion).start();
