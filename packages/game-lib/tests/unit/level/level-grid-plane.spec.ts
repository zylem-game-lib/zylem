import { Box3, Scene, Vector3, type LineSegments, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { frameForPlane } from '@zylem/bridge';
import { ConstructionGrid } from '../../../src/lib/debug/construction-grid';

function gridIn(scene: Scene): Object3D {
	const grid = scene.getObjectByName('__zylem_construction_grid__');
	if (!grid) throw new Error('grid is not in the scene');
	return grid;
}

describe('ConstructionGrid on a draw plane', () => {
	it('extends an off-centre stage one screen past each edge on the ground', () => {
		const scene = new Scene();
		const grid = new ConstructionGrid();
		grid.addTo(scene);
		grid.setIncrement(0.25);
		grid.setPlane(null);
		grid.setCoverage(
			{ min: { x: 50.25, y: -4, z: -17.5 }, max: { x: 201, y: 70, z: -5 } },
			{ width: 24, height: 12 }
		);

		const box = new Box3().setFromObject(gridIn(scene));
		expect(box.min.toArray()).toEqual([26, 0, -30]);
		expect(box.max.toArray()).toEqual([225, 0, 7]);
		grid.dispose();
	});

	it('projects the stage onto a tilemap plane without shifting the bounds by the focus', () => {
		const scene = new Scene();
		const grid = new ConstructionGrid();
		grid.addTo(scene);
		grid.setIncrement(1);
		grid.setPlane(frameForPlane({ x: 0, y: 0, z: 1 }, 0), { x: 24, y: -7, z: 0 });
		grid.setCoverage(
			{ min: { x: 0, y: -14, z: -70 }, max: { x: 48, y: 0, z: 90 } },
			{ width: 18, height: 10 }
		);

		const box = new Box3().setFromObject(gridIn(scene));
		expect(box.min.x).toBeCloseTo(-18);
		expect(box.max.x).toBeCloseTo(66);
		expect(box.min.y).toBeCloseTo(-24);
		expect(box.max.y).toBeCloseTo(10);
		grid.dispose();
	});

	it('reuses the rendered geometry while the expanded edges stay on the same lines', () => {
		const scene = new Scene();
		const grid = new ConstructionGrid();
		grid.addTo(scene);
		const bounds = { min: { x: -10, y: 0, z: -10 }, max: { x: 14, y: 1, z: 80 } };
		const geometryIds = () => gridIn(scene).children.map(line => (line as LineSegments).geometry.uuid);
		grid.setIncrement(0.25);
		grid.setPlane(null);
		grid.setCoverage(bounds, { width: 16.2, height: 9 });
		const initial = geometryIds();

		grid.setIncrement(0.25);
		grid.setPlane(null);
		grid.setCoverage(bounds, { width: 16.9, height: 9 });
		expect(geometryIds()).toEqual(initial);
		grid.setCoverage(bounds, { width: 18, height: 9 });
		expect(new Box3().setFromObject(gridIn(scene)).max.x).toBe(32);
		grid.dispose();
	});

	it('bounds the line count on long stages while keeping lines on the lattice', () => {
		const scene = new Scene();
		const grid = new ConstructionGrid();
		grid.addTo(scene);
		grid.setIncrement(0.25);
		grid.setCoverage(
			{ min: { x: -12000, y: 0, z: 0 }, max: { x: 18000, y: 1, z: 10 } },
			{ width: 18, height: 10 }
		);

		const object = gridIn(scene);
		const box = new Box3().setFromObject(object);
		expect(box.min.x).toBe(-12018);
		expect(box.max.x).toBe(18018);
		let lineCount = 0;
		for (const line of object.children as LineSegments[]) {
			const vertices = line.geometry.getAttribute('position');
			lineCount += vertices.count / 2;
			for (let i = 0; i < vertices.count; i += 2) {
				if (!Number.isInteger(vertices.getX(i) * 4)) throw new Error('line off grid');
			}
		}
		expect(lineCount).toBeLessThan(20_000);
		grid.dispose();
	});

	it('lies on the plane, on lines nearest the focus, and goes back to the ground', () => {
		const scene = new Scene();
		const grid = new ConstructionGrid();
		grid.addTo(scene);
		grid.setIncrement(0.25);
		const top = frameForPlane({ x: 0, y: 1, z: 0 }, 1);

		grid.setPlane(top, { x: 10.3, y: 1, z: -5.2 });
		const object = gridIn(scene);
		expect(object.position.x).toBeCloseTo(10, 9);
		expect(object.position.y).toBeCloseTo(1, 2);
		expect(object.position.y).toBeGreaterThan(1);
		expect(object.position.z).toBeCloseTo(-5, 9);

		grid.setPlane(null);
		expect(object.position.toArray()).toEqual([0, 0, 0]);
		expect(object.quaternion.toArray()).toEqual([0, 0, 0, 1]);
		grid.dispose();
	});

	it('turns the grid to face a wall, its X along the frame u', () => {
		const scene = new Scene();
		const grid = new ConstructionGrid();
		grid.addTo(scene);
		grid.setIncrement(1);
		const wall = frameForPlane({ x: 1, y: 0, z: 0 }, 2);

		grid.setPlane(wall, { x: 2, y: 3.4, z: 0.6 });
		const object = gridIn(scene);
		const normal = new Vector3(0, 1, 0).applyQuaternion(object.quaternion);
		const along = new Vector3(1, 0, 0).applyQuaternion(object.quaternion);
		expect(normal.x).toBeCloseTo(1, 9);
		expect(along.z).toBeCloseTo(wall.u.z, 9);
		expect(object.position.x).toBeCloseTo(2, 2);
		expect(object.position.y).toBeCloseTo(3, 9);
		expect(object.position.z).toBeCloseTo(1, 9);
		grid.dispose();
	});
});
