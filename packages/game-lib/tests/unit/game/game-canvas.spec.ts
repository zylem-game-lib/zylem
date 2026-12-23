import { expect, it } from 'vitest';
import { GameCanvas } from '../../../src/lib/game/game-canvas';

it('keeps the initial and renderer canvases clickable without browser highlights', () => {
	const container = document.createElement('div');
	document.body.appendChild(container);
	const game = new GameCanvas({ id: 'game', container, aspectRatio: 1 });

	function checkMountedCanvas() {
		const style = getComputedStyle(container.querySelector('canvas')!);
		expect(style.userSelect).toBe('none');
		expect(style.getPropertyValue('-webkit-user-select')).toBe('none');
		expect(style.getPropertyValue('-webkit-touch-callout')).toBe('none');
		expect(style.getPropertyValue('-webkit-tap-highlight-color')).toBe('transparent');
		expect(style.pointerEvents).not.toBe('none');
	}

	try {
		game.mountCanvas();
		checkMountedCanvas();
		game.mountRenderer(document.createElement('canvas'), () => {});
		checkMountedCanvas();
	} finally {
		game.destroy();
		container.remove();
	}
});
