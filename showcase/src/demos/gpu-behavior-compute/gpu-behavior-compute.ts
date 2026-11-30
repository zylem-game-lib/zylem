import { createCamera, createGame, createStage, Perspectives } from '@zylem/game-lib/core';
import { createSpriteBatch, createText } from '@zylem/game-lib/entity';
import { useMouse } from '@zylem/game-lib/input';
import { loadAgentMotion } from '@zylem/gpu-behavior-experiment';
import type { ShowcaseDemo } from '../../demo-types';
import ship from './zylem-ship.png';

export default async function createDemo(): Promise<ShowcaseDemo> {
	const shipCount = 10_000;
	const bounds = { width: 100, height: 100 };
	const overview = 108;
	let height = overview;
	const position = { x: 0, y: 0, z: 10 };
	const camera = createCamera({ perspective: Perspectives.Fixed2D, position, zoom: height });
	const stage = createStage({ backgroundColor: '#101b26' }, camera);
	stage.add(createSpriteBatch({
		name: 'Fleet', count: shipCount, image: ship, size: { x: 1.5 * 235 / 256, y: 1.5 },
		position: { x: -bounds.width / 2, y: -bounds.height / 2, z: 0 },
		simulation: await loadAgentMotion(bounds),
		onError: error => stage.add(createText({ text: error.message, stickToViewport: true, screenAnchor: 'center' })),
	}));

	stage.setInputConfiguration(useMouse('p1', { wheel: true }));
	stage.onUpdate(({ inputs: { p1 } }) => {
		if (!p1.wheel?.y || !p1.pointer) return;
		const next = Math.max(overview / 8, Math.min(overview, height * 2 ** (p1.wheel.y / 360)));
		const { x, y } = camera.cameraRef.screenResolution;
		const limit = (overview - next) / 2;
		const clamp = (n: number) => Math.max(-limit, Math.min(limit, n));
		position.x = clamp(position.x + p1.pointer.centerX * (height - next) * x / y / 2);
		position.y = clamp(position.y - p1.pointer.centerY * (height - next) / 2);
		height = next;
		camera.setPerspective(Perspectives.Fixed2D, { position, zoom: height });
	});

	return {
		game: createGame({ id: 'gpu-behavior-compute', debug: false }, stage),
		description: `${shipCount.toLocaleString('en-US')} ships accelerate, turn and wrap around the field. The GPU updates their motion and draws every ship from the same buffer.`,
		controls: ['Scroll: Zoom at the pointer'],
	};
}
