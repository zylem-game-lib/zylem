import { OrthographicCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { createCamera } from '../../../src/lib/camera/camera';

describe('createCamera vector inputs', () => {
	it('accepts object and tuple vector inputs for camera configuration', () => {
		const camera = createCamera({
			position: { x: 3, y: 4 },
			target: [0, 2, -5],
			screenResolution: [800, 600],
		});

		expect(camera.cameraRef.camera.position.toArray()).toEqual([3, 4, 0]);
		expect(camera.cameraRef.screenResolution.toArray()).toEqual([800, 600]);
	});
});

describe('createCamera fixed-2d perspective', () => {
	it('keeps z=0 camera configs in front of the 2D playfield and preserves zoom', () => {
		const camera = createCamera({
			perspective: 'fixed-2d',
			position: { x: 0, y: 0, z: 0 },
			zoom: 24,
			screenResolution: [1280, 720],
		});

		expect(camera.cameraRef.frustumSize).toBe(24);

		camera.cameraRef.update(1 / 60);
		const ortho = camera.cameraRef.camera as OrthographicCamera;
		expect(ortho).toBeInstanceOf(OrthographicCamera);
		expect(ortho.position.toArray()).toEqual([0, 0, 10]);
		expect(ortho.near).toBe(0.1);
		expect(camera.cameraRef.frustumSize).toBe(24);

		ortho.updateMatrixWorld();
		const playfieldOrigin = new Vector3(0, 0, 0).project(ortho);
		expect(playfieldOrigin.z).toBeGreaterThan(-1);
		expect(playfieldOrigin.z).toBeLessThan(1);

		// Sticky HUD sprites default to zDistance = 1 (camera-local z = -1)
		const hudPlanePoint = new Vector3(0, 0, ortho.position.z - 1).project(ortho);
		expect(hudPlanePoint.z).toBeGreaterThan(-1);
		expect(hudPlanePoint.z).toBeLessThan(1);
	});

	it('preserves orthographic zoom across resize calls', () => {
		const camera = createCamera({
			perspective: 'fixed-2d',
			position: { x: 0, y: 0, z: 0 },
			zoom: 24,
			screenResolution: [1280, 720],
		});

		camera.cameraRef.update(1 / 60);
		camera.cameraRef.resize(1600, 900);

		const ortho = camera.cameraRef.camera as OrthographicCamera;
		expect(camera.cameraRef.frustumSize).toBe(24);
		expect(ortho.top).toBe(12);
		expect(ortho.bottom).toBe(-12);
		expect(ortho.right).toBeCloseTo(24 * (1600 / 900) / 2);
		expect(ortho.left).toBeCloseTo(-24 * (1600 / 900) / 2);
	});

	it('preserves explicit non-zero z positions for fixed-2d cameras', () => {
		const camera = createCamera({
			perspective: 'fixed-2d',
			position: { x: 2, y: -3, z: 25 },
			zoom: 12,
			screenResolution: [800, 600],
		});

		camera.cameraRef.update(1 / 60);
		expect(camera.cameraRef.camera.position.toArray()).toEqual([2, -3, 25]);
		expect(camera.getState().finalPose?.lookAt?.toArray()).toEqual([2, -3, 0]);
		expect(camera.cameraRef.frustumSize).toBe(12);
	});
});
