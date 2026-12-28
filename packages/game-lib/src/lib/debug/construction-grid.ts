/**
 * Draw the snap lattice on the ground, an orthographic view plane, or the
 * active level drawing plane.
 *
 * Two overlaid grids: fine lines at the translation snap increment, and heavier
 * lines every metre. Without the coarse pass a 0.25 grid over any useful area
 * reads as flat grey noise.
 */

import {
	Box3,
	BufferGeometry,
	Float32BufferAttribute,
	Group,
	LineBasicMaterial,
	LineSegments,
	Matrix4,
	Vector3,
	type Scene,
} from 'three';

const FINE_COLOR = 0x2f3947;
const COARSE_COLOR = 0x4a5568;

/** Half-width of the starting grid before the stage has any content. */
const EMPTY_EXTENT = 20;

/** Per axis and pass. Thin out exceptionally long axes without shifting the snap lattice. */
const MAX_INTERVALS = 4096;

function* gridLines(min: number, max: number, step: number): Generator<number> {
	const stride = Math.max(1, Math.ceil((max - min) / (MAX_INTERVALS * step)));
	const spacing = step * stride;
	const first = Math.ceil(min / spacing);
	const count = Math.min(MAX_INTERVALS, Math.floor(max / spacing) - first);
	for (let i = 0; i <= count; i++) yield (first + i) * spacing;
}

/** How far a plane grid sits off its plane, so it does not fight the face it lies on. */
const PLANE_LIFT = 2e-3;

interface GridPoint {
	x: number;
	y: number;
	z: number;
}

/** A plane as a draw frame names it: a point on it, its in-plane `u`, and its normal. */
export interface GridPlane {
	origin: GridPoint;
	u: GridPoint;
	normal: GridPoint;
}

const _u = new Vector3();
const _normal = new Vector3();
const _w = new Vector3();
const _offset = new Vector3();
const _projected = new Box3();

export class ConstructionGrid {
	private group = new Group();
	private worldToPlane = new Matrix4();
	private scene: Scene | null = null;
	private helpers: LineSegments<BufferGeometry, LineBasicMaterial>[] = [];
	private minX = -EMPTY_EXTENT;
	private maxX = EMPTY_EXTENT;
	private minZ = -EMPTY_EXTENT;
	private maxZ = EMPTY_EXTENT;
	private increment = 0;

	constructor() {
		this.group.name = '__zylem_construction_grid__';
		// Behind the gizmo but still unlit and untouched by tone mapping.
		this.group.renderOrder = -1;
		this.group.visible = false;
	}

	addTo(scene: Scene): void {
		if (this.scene === scene) return;
		this.scene = scene;
		scene.add(this.group);
	}

	/** Rebuild only when the increment actually changed; this allocates. */
	setIncrement(increment: number): void {
		if (!Number.isFinite(increment) || increment <= 0 || increment === this.increment) return;
		this.increment = increment;
		this.rebuild();
	}

	setVisible(visible: boolean): void {
		this.group.visible = visible;
	}

	get visible(): boolean {
		return this.group.visible;
	}

	/**
	 * Lay the grid on a plane, or back on y=0 with `null`.
	 *
	 * The plane's `u` runs along the grid's X. The grid centres on the lines
	 * nearest `focus`, shifted by whole cells, so it stays on the world lattice.
	 */
	setPlane(plane: GridPlane | null, focus?: GridPoint): void {
		if (!plane) {
			this.group.position.set(0, 0, 0);
			this.group.quaternion.identity();
			this.worldToPlane.identity();
			return;
		}
		_u.set(plane.u.x, plane.u.y, plane.u.z).normalize();
		_normal.set(plane.normal.x, plane.normal.y, plane.normal.z).normalize();
		_w.crossVectors(_u, _normal);
		this.worldToPlane.makeBasis(_u, _normal, _w);
		this.group.quaternion.setFromRotationMatrix(this.worldToPlane);
		this.worldToPlane.transpose();
		this.group.position.set(plane.origin.x, plane.origin.y, plane.origin.z);
		if (focus) {
			const cell = this.wholeCell();
			_offset.set(focus.x, focus.y, focus.z).sub(this.group.position);
			this.group.position
				.addScaledVector(_u, Math.round(_offset.dot(_u) / cell) * cell)
				.addScaledVector(_w, Math.round(_offset.dot(_w) / cell) * cell);
		}
		this.group.position.addScaledVector(_normal, PLANE_LIFT);
	}

	/** Leave one full screen of grid beyond each edge of the stage, rounded out to metres. */
	setCoverage(
		bounds: { min: GridPoint; max: GridPoint } | null,
		screen: { width: number; height: number }
	): void {
		if (bounds) {
			// Project all eight corners. The world extremes need not be the same
			// corners as the extremes in a sloped draw plane's local X and Z.
			_projected.min.copy(bounds.min).sub(this.group.position);
			_projected.max.copy(bounds.max).sub(this.group.position);
			_projected.applyMatrix4(this.worldToPlane);
		} else {
			_projected.min.setScalar(0);
			_projected.max.setScalar(0);
		}
		const width = bounds ? screen.width : Math.max(screen.width, EMPTY_EXTENT);
		const height = bounds ? screen.height : Math.max(screen.height, EMPTY_EXTENT);
		const minX = Math.floor(_projected.min.x - width);
		const maxX = Math.ceil(_projected.max.x + width);
		const minZ = Math.floor(_projected.min.z - height);
		const maxZ = Math.ceil(_projected.max.z + height);
		if (minX === this.minX && maxX === this.maxX && minZ === this.minZ && maxZ === this.maxZ) return;
		this.minX = minX;
		this.maxX = maxX;
		this.minZ = minZ;
		this.maxZ = maxZ;
		this.rebuild();
	}

	dispose(): void {
		this.clearHelpers();
		this.scene?.remove(this.group);
		this.scene = null;
	}

	private rebuild(): void {
		this.clearHelpers();
		if (!this.increment) return;
		if (this.increment !== 1) this.addLines(this.increment, FINE_COLOR, 0.35);
		this.addLines(1, COARSE_COLOR, 0.6);
	}

	private addLines(step: number, color: number, opacity: number): void {
		const vertices: number[] = [];
		for (const x of gridLines(this.minX, this.maxX, step)) {
			vertices.push(x, 0, this.minZ, x, 0, this.maxZ);
		}
		for (const z of gridLines(this.minZ, this.maxZ, step)) {
			vertices.push(this.minX, 0, z, this.maxX, 0, z);
		}
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
		const material = new LineBasicMaterial({
			color, opacity, transparent: true, depthWrite: false, toneMapped: false,
		});
		const helper = new LineSegments(geometry, material);
		this.helpers.push(helper);
		this.group.add(helper);
	}

	/** The shortest shift that is whole fine steps and whole metres, so neither set of lines moves. */
	private wholeCell(): number {
		const step = this.increment > 0 ? this.increment : 1;
		for (let count = 1; count <= 64; count += 1) {
			const cell = step * count;
			if (cell >= 1 - 1e-6 && Math.abs(cell - Math.round(cell)) < 1e-6) return cell;
		}
		return Math.max(1, step);
	}

	private clearHelpers(): void {
		for (const helper of this.helpers) {
			this.group.remove(helper);
			helper.geometry.dispose();
			helper.material.dispose();
		}
		this.helpers.length = 0;
	}
}
