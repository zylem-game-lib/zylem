import { Color } from 'three';
import {
	createCamera,
	createGame,
	createStage,
	loadTiledLevel,
	Perspectives,
} from '@zylem/game-lib/core';
import { createBox, createText, ZONE_TYPE } from '@zylem/game-lib/entity';
import { registerEntityType, registerSwatchSource, getSwatchSource } from '@zylem/game-lib/catalog';
import {
	CooldownBehavior,
	Platformer2DBehavior,
	type Platformer2DEntity,
} from '@zylem/game-lib/behavior';
import type { ShowcaseDemo } from '../../demo-types';

export default async function createDemo(): Promise<ShowcaseDemo> {
	const map = await loadTiledLevel(import.meta.env.BASE_URL + 'maps/foundry/map.tmj');
	const start = map.entities.find((entry) => entry.typeId === 'spawn' && entry.name === 'entry')!;
	const player = createBox({
		name: 'Runner',
		size: { x: 0.68, y: 1.05, z: 0.55 },
		position: start.pose.position,
		color: new Color('#94eee3'),
		collision: { lockRotations: true, lockTranslations: [false, false, true] },
	});
	player.use(Platformer2DBehavior, {
		walkSpeed: 5,
		runSpeed: 5,
		jumpForce: 12.5,
		gravity: 20,
		useAttachedCollider: false,
		shape: { halfHeight: 0.24, radius: 0.29 },
	});
	player.onUpdate(({ me, inputs }) => {
		const intent = (me as Partial<Platformer2DEntity>).$platformer2D;
		if (intent) {
			intent.moveX = inputs.p1.axes.Horizontal.value;
			intent.jump = inputs.p1.buttons.A.held > 0;
		}
	});

	const unregister = [
		registerEntityType({
			id: 'foundry-hopper',
			label: 'Foundry hopper',
			defaultProps: { color: '#ffe3946f' },
			create: ({ position, props }) => {
				const color = String(props.color);
				const hopper = createBox({
					position,
					size: { x: 0.65, y: 0.65, z: 0.5 },
					color: new Color(color.length === 9 ? '#' + color.slice(3) : color),
					collision: { lockRotations: true, lockTranslations: [false, false, true] },
				});
				const platformer = hopper.use(Platformer2DBehavior, {
					jumpForce: 5,
					gravity: 20,
					useAttachedCollider: false,
					shape: { halfHeight: 0.075, radius: 0.25 },
				});
				let sinceJump = 1;
				hopper.onUpdate(({ me, delta }) => {
					sinceJump += delta;
					if (sinceJump >= 1.5 && platformer.isGrounded()) sinceJump = 0;
					const intent = (me as Partial<Platformer2DEntity>).$platformer2D;
					if (intent) intent.jump = sinceJump < 0.5;
				});
				return hopper;
			},
		}),
	];
	if (!getSwatchSource('behavior', 'Platformer2DBehavior'))
		unregister.push(
			registerSwatchSource({
				kind: 'behavior',
				id: 'Platformer2DBehavior',
				descriptor: Platformer2DBehavior,
			})
		);
	if (!getSwatchSource('behavior', 'CooldownBehavior'))
		unregister.push(
			registerSwatchSource({
				kind: 'behavior',
				id: 'CooldownBehavior',
				descriptor: CooldownBehavior,
			})
		);

	const camera = createCamera({
		perspective: Perspectives.Fixed2D,
		position: [12, -5.6, 16],
		zoom: 15,
		skipDebugOrbit: true,
	});
	const stage = createStage({ backgroundColor: new Color('#172e3b') }, camera).playLevel(map);
	stage.setInputConfiguration({
		p1: {
			includeDefaults: false,
			key: {
				ArrowLeft: ['axes.Left'],
				ArrowRight: ['axes.Right'],
				' ': ['buttons.A'],
			},
		},
	});
	const status = createText({
		name: 'checkpoint-status',
		text: 'Reach the amber flag',
		fontSize: 16,
		stickToViewport: true,
		screenAnchor: 'top-left',
		screenPosition: { x: 16, y: 14 },
	});
	stage.add(player, status);
	stage.onSetup(() =>
		stage.getEntityByName('checkpoint', ZONE_TYPE)?.onEnter(({ visitor }) => {
			if (visitor === player) status.updateText('Checkpoint reached');
		})
	);
	const game = createGame({ id: 'tiled-platformer' }, stage).onDestroy(() =>
		unregister.forEach((remove) => remove())
	);
	return {
		game,
		description:
			'A Tiled level drives the platforms, slopes, jump-through ledges, and checkpoint. Both hoppers use the same factory with different jump forces.',
		controls: ['← / →: move', 'Space: jump'],
	};
}
