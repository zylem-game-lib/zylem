import { describe, expect, it, vi } from 'vitest';
import {
	Group,
	OrthographicCamera,
	PerspectiveCamera,
	Quaternion,
	Sprite,
	Vector2,
	Vector3,
} from 'three';

import { InputManager } from '../../../src/lib/input/input-manager';
import {
	animatedScreenBox,
	applyViewportPlacement,
	placeOnViewport,
} from '../../../src/lib/entities/screen-anchor';
import { syncRenderPoses } from '../../../src/lib/systems/transformable.system';
import { CameraPipeline } from '../../../src/lib/camera/camera-pipeline';
import { ThirdPersonPerspective } from '../../../src/lib/camera/perspectives/third-person-perspective';
import { ZylemCamera } from '../../../src/lib/camera/zylem-camera';
import { Perspectives } from '../../../src/lib/camera/perspective';

describe('steady-state zero-allocation regression guards', () => {
	it('double-buffers InputManager frames and skips navigator.getGamepads when disconnected', () => {
		const getGamepads = vi.fn(() => []);
		vi.stubGlobal('navigator', { getGamepads });

		const manager = new InputManager();
		// Constructor may inspect navigator.getGamepads once per slot; clear spy before steady-state loop.
		getGamepads.mockClear();

		const frame0 = manager.getInputs(1 / 60);
		const frame1 = manager.getInputs(1 / 60);
		const frame2 = manager.getInputs(1 / 60);
		const frame3 = manager.getInputs(1 / 60);

		expect(frame0).not.toBe(frame1);
		expect(frame2).toBe(frame0);
		expect(frame3).toBe(frame1);
		expect(frame2.p1.buttons.A).toBe(frame0.p1.buttons.A);
		expect(frame3.p1.axes.Horizontal).toBe(frame1.p1.axes.Horizontal);
		expect(getGamepads).not.toHaveBeenCalled();

		manager.dispose();
		vi.unstubAllGlobals();
	});

	it('applyViewportPlacement matches placeOnViewport + animatedScreenBox for perspective and ortho cameras', () => {
		const persp = new PerspectiveCamera(60, 16 / 9, 0.1, 1000);
		const ortho = new OrthographicCamera(-8, 8, 4.5, -4.5, 0.1, 1000);
		const animations = [
			undefined,
			{ type: 'float' as const, duration: 2, amount: 12 },
			{ type: 'sway' as const, duration: 1.5, amount: 8 },
			{ type: 'pulse' as const, duration: 1.2, amount: 15 },
		];

		for (const camera of [persp, ortho]) {
			for (const animation of animations) {
				const viewport = { width: 1280, height: 720 };
				const point = { x: 240, y: 120 };
				const pivot = { x: 0.25, y: 0.75 };
				const size = { width: 160, height: 48 };
				const elapsed = 0.42;

				const boxed = animatedScreenBox(point, size, animation, elapsed);
				const expected = placeOnViewport({
					camera,
					viewport,
					point: boxed.point,
					pivot,
					size: boxed.size,
					zDistance: 2.5,
				});

				const sprite = new Sprite();
				const group = new Group();
				applyViewportPlacement(
					camera,
					viewport.width,
					viewport.height,
					point.x,
					point.y,
					pivot.x,
					pivot.y,
					size.width,
					size.height,
					2.5,
					animation,
					elapsed,
					sprite,
					group,
				);

				expect(sprite.scale.x).toBeCloseTo(expected.scale.x, 6);
				expect(sprite.scale.y).toBeCloseTo(expected.scale.y, 6);
				expect(group.position.x).toBeCloseTo(expected.position.x, 6);
				expect(group.position.y).toBeCloseTo(expected.position.y, 6);
				expect(group.position.z).toBeCloseTo(expected.position.z, 6);
			}
		}
	});

	it('syncRenderPoses uses writeRenderPose fast path without calling translation()/rotation()', () => {
		const translation = vi.fn(() => ({ x: 99, y: 99, z: 99 }));
		const rotation = vi.fn(() => ({ x: 0, y: 0, z: 0, w: 1 }));
		const writeRenderPose = vi.fn(
			(
				_alpha: number,
				outPos: { x: number; y: number; z: number },
				outRot: { x: number; y: number; z: number; w: number },
			) => {
				outPos.x = 3;
				outPos.y = 4;
				outPos.z = 5;
				outRot.x = 0;
				outRot.y = 0;
				outRot.z = 0;
				outRot.w = 1;
				return true;
			},
		);

		const group = new Group();
		const entity = {
			uuid: 'e1',
			body: { writeRenderPose, translation, rotation },
			group,
			mesh: null,
			transformStore: { dirty: { position: false, rotation: false } },
		} as any;

		const map = new Map([['e1', entity]]);
		syncRenderPoses({ _childrenMap: map, _world: { interpolationAlpha: 0.5 } } as any);

		expect(writeRenderPose).toHaveBeenCalledTimes(1);
		expect(translation).not.toHaveBeenCalled();
		expect(rotation).not.toHaveBeenCalled();
		expect(group.position.x).toBe(3);
		expect(group.position.y).toBe(4);
		expect(group.position.z).toBe(5);
	});

	it('reuses CameraPipeline poses, ThirdPersonPerspective trail ring buffer, and ZylemCamera context', () => {
		const perspective = new ThirdPersonPerspective({
			distance: 8,
			height: 4,
			trailDelay: 0.1,
			trailBufferSize: 32,
		});
		const pipeline = new CameraPipeline(perspective);
		const targetPos = new Vector3(0, 1, 0);
		const ctx = {
			dt: 1 / 60,
			time: 0,
			viewport: { width: 1280, height: 720, aspect: 16 / 9 },
			targets: { primary: { position: targetPos } },
		};

		const firstFinal = pipeline.run(ctx);
		for (let i = 1; i <= 120; i++) {
			ctx.time = i / 60;
			targetPos.set(i * 0.1, 1 + Math.sin(i * 0.1), i * 0.05);
			const nextFinal = pipeline.run(ctx);
			expect(nextFinal).toBe(firstFinal);
		}
		expect(firstFinal.lookAt).toBeDefined();
		expect(firstFinal.lookAt!.x).toBeGreaterThan(5);

		const cam = new ZylemCamera(Perspectives.ThirdPerson, new Vector2(1280, 720));
		const group = new Group();
		group.position.set(1, 2, 3);
		cam.targets = [{ group } as any];
		cam.update(1 / 60);
		group.position.set(2, 3, 4);
		cam.update(1 / 60);
		expect(cam.camera.position.length()).toBeGreaterThan(0);
	});
});
