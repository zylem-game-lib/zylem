import { createCamera, createGame, createStage, loadTiledLevel, Perspectives } from '@zylem/game-lib/core';
import type { LevelDocument } from '@zylem/game-lib/core';
import { createBox } from '@zylem/game-lib/entity';
import { Platformer2DBehavior, type Platformer2DEntity } from '@zylem/game-lib/behavior/action/platform';

export async function startPlatformer(mapUrl: string) {
	const level = await loadTiledLevel(mapUrl, { pixelsPerUnit: 16 });
	const start = level.entities.find(entry => entry.typeId === 'spawn' && entry.name === 'entry');
	if (!start?.pose.position) throw new Error('Place a Spawn point named entry in Tiled.');
	const position = start.pose.position;
	const camera = createCamera({
		perspective: Perspectives.Fixed2D, position: [position.x, position.y, 12], zoom: 12,
	});
	const stage = createStage(camera).playLevel(level);
	const player = createBox({ position, size: { x: 0.7, y: 1, z: 0.6 }, collision: { lockRotations: true } });
	player.use(Platformer2DBehavior, {});
	player.onUpdate(({ me, inputs }) => {
		const intent = (me as Partial<Platformer2DEntity>).$platformer2D;
		if (intent) {
			intent.moveX = inputs.p1.axes.Horizontal.value;
			intent.jump = inputs.p1.buttons.A.held > 0;
		}
	});
	stage.add(player);
	return createGame(stage).start();
}

export function createArenaStage(arena: LevelDocument) {
	return createStage().playLevel(arena);
}
