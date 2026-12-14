/**
 * 2D tilemap editing tools and collision-bound overlays for `LevelSession`.
 *
 * Keeps tile painting/erasing/fill/eyedropper and map-space collision box,
 * polygon, and vertex manipulation isolated from the 3D CSG brush session.
 * Every edit emits a `LevelGesture` so undo/redo and saving go through the
 * editor's single document pipeline.
 */

import {
	BufferGeometry,
	DoubleSide,
	Float32BufferAttribute,
	Group,
	Line,
	LineBasicMaterial,
	Mesh,
	MeshBasicMaterial,
	type Camera,
	type Object3D,
} from 'three';
import {
	DEFAULT_TILE_BRUSH,
	encodeTileCell,
	isConvexTilePolygon,
	tileCellToWorld,
	tileCollisionId,
	tilePixelToWorld,
	worldToTileCell,
	worldToTilePixel,
	type BridgeDebugTool,
	type BrushVec3,
	type LevelGesture,
	type LevelSyncPayload,
	type LevelTileLayer,
	type LevelTilemap,
	type TileBrushSettings,
	type TileCellPatch,
	type TileCollision,
	type TilePoint,
} from '@zylem/bridge';
import type { GizmoRay } from '../debug/transform-gizmo';
import {
	edgeHighlight,
	faceHighlight,
	HOVER_COLOR,
	OverlaySlot,
	SELECTION_COLOR,
	vertexHighlight,
} from './level-highlight';
import { cameraProjector, pointerOnScreen, segmentDistance } from './level-pick';
import { tileLayerCollisionShapes } from './tilemap-play';

const TILE_SOLID_COLOR = 0x38bdf8;
const ONE_WAY_COLOR = 0xf59e0b;
const COLLISION_SOLID_COLOR = 0x22c55e;
const INVALID_COLOR = 0xef4444;
const ERASE_COLOR = 0xf43f5e;
const PAINT_PREVIEW_COLOR = 0x38bdf8;

const VERTEX_HIT_PIXELS = 12;
const EDGE_HIT_PIXELS = 10;
const OVERLAY_Z = 0.04;
const HANDLE_Z = 0.06;

const TILEMAP_TOOLS = new Set<BridgeDebugTool>([
	'tile-paint',
	'tile-erase',
	'tile-eyedropper',
	'tile-fill',
	'collision-box',
	'collision-polygon',
	'collision-vertex',
]);

export function isTilemapTool(tool: BridgeDebugTool): boolean {
	return TILEMAP_TOOLS.has(tool);
}

export interface TilemapPointerInput {
	shiftKey?: boolean;
	altKey?: boolean;
}

export interface TilemapSessionHost {
	camera(): Camera | null;
	viewport(): { width: number; height: number } | null;
	snapStep(): number;
	publishGesture(gesture: LevelGesture): void;
	publishNotice(message: string): void;
	publishSelectCollision(id: string | null): void;
}

type HeldTileAction =
	| {
			kind: 'tile-stroke';
			layerIndex: number;
			erase: boolean;
			targetGid: number;
			cells: Map<string, TileCellPatch>;
	  }
	| {
			kind: 'collision-box';
			start: TilePoint;
			current: TilePoint;
	  }
	| {
			kind: 'collision-vertex';
			id: string;
			oneWay?: boolean;
			vertexIndex: number;
			original: TilePoint[];
			current: TilePoint[];
			moved: boolean;
	  };

/** Intersect a world ray with the `z = 0` XY tilemap plane. */
export function rayToXY(ray: GizmoRay): { x: number; y: number } | null {
	if (Math.abs(ray.direction.z) < 1e-6) return null;
	const t = -ray.origin.z / ray.direction.z;
	if (!Number.isFinite(t) || t < 0) return null;
	return {
		x: ray.origin.x + ray.direction.x * t,
		y: ray.origin.y + ray.direction.y * t,
	};
}

function snapCoord(value: number, step: number): number {
	return step > 0 ? Math.round(value / step) * step : value;
}

function activeLayerOf(map: LevelTilemap, brush: TileBrushSettings): {
	layer: LevelTileLayer;
	index: number;
} | null {
	if (map.layers.length === 0) return null;
	const index = Math.min(Math.max(0, brush.layerIndex), map.layers.length - 1);
	return { layer: map.layers[index]!, index };
}

function polygonToWorld(map: LevelTilemap, points: readonly TilePoint[], z = OVERLAY_Z): BrushVec3[] {
	return points.map((p) => tilePixelToWorld(map, p, z));
}

function closedRingLine(corners: readonly BrushVec3[], color: number, renderOrder = 18): Line {
	const flat: number[] = [];
	for (const p of corners) flat.push(p.x, p.y, p.z);
	if (corners.length > 0) flat.push(corners[0]!.x, corners[0]!.y, corners[0]!.z);
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new Float32BufferAttribute(flat, 3));
	const line = new Line(
		geometry,
		new LineBasicMaterial({ color, depthTest: false, transparent: true })
	);
	line.renderOrder = renderOrder;
	line.frustumCulled = false;
	return line;
}

function filledPolygonMesh(
	corners: readonly BrushVec3[],
	color: number,
	opacity: number,
	renderOrder = 16
): Mesh | null {
	if (corners.length < 3) return null;
	const positions: number[] = [];
	for (const p of corners) positions.push(p.x, p.y, p.z);
	const indices: number[] = [];
	for (let i = 1; i < corners.length - 1; i += 1) indices.push(0, i, i + 1);
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
	geometry.setIndex(indices);
	const mesh = new Mesh(
		geometry,
		new MeshBasicMaterial({
			color,
			transparent: true,
			opacity,
			side: DoubleSide,
			depthTest: false,
			depthWrite: false,
		})
	);
	mesh.renderOrder = renderOrder;
	mesh.frustumCulled = false;
	return mesh;
}

function boxCorners(a: TilePoint, b: TilePoint): TilePoint[] {
	const minX = Math.min(a.x, b.x);
	const maxX = Math.max(a.x, b.x);
	const minY = Math.min(a.y, b.y);
	const maxY = Math.max(a.y, b.y);
	return [
		{ x: minX, y: minY },
		{ x: maxX, y: minY },
		{ x: maxX, y: maxY },
		{ x: minX, y: maxY },
	];
}

function rectWorldCorners(cx: number, cy: number, width: number, height: number, z = OVERLAY_Z): BrushVec3[] {
	const hw = width / 2;
	const hh = height / 2;
	return [
		{ x: cx - hw, y: cy + hh, z },
		{ x: cx + hw, y: cy + hh, z },
		{ x: cx + hw, y: cy - hh, z },
		{ x: cx - hw, y: cy - hh, z },
	];
}

/** Compute contiguous 4-connected cells matching the starting cell's GID. */
export function computeFloodFill(
	layer: LevelTileLayer,
	startCol: number,
	startRow: number,
	targetGid: number
): TileCellPatch[] {
	const startIndex = startRow * layer.width + startCol;
	const original = layer.cells[startIndex] ?? 0;
	if (original === targetGid) return [];
	const visited = new Uint8Array(layer.width * layer.height);
	const stack: Array<[number, number]> = [[startCol, startRow]];
	const patches: TileCellPatch[] = [];
	while (stack.length > 0) {
		const [col, row] = stack.pop()!;
		if (col < 0 || row < 0 || col >= layer.width || row >= layer.height) continue;
		const index = row * layer.width + col;
		if (visited[index]) continue;
		if ((layer.cells[index] ?? 0) !== original) continue;
		visited[index] = 1;
		patches.push({ col, row, gid: targetGid });
		stack.push([col + 1, row], [col - 1, row], [col, row + 1], [col, row - 1]);
	}
	return patches;
}

export class TilemapSession {
	private cursorSlot: OverlaySlot;
	private strokeSlot: OverlaySlot;
	private held: HeldTileAction | null = null;
	private polygonPoints: TilePoint[] = [];
	private polygonCursor: TilePoint | null = null;

	constructor(
		toolsRoot: Object3D,
		private readonly host: TilemapSessionHost
	) {
		this.cursorSlot = new OverlaySlot(toolsRoot);
		this.strokeSlot = new OverlaySlot(toolsRoot);
	}

	get hasGesture(): boolean {
		return this.held !== null || this.polygonPoints.length > 0;
	}

	cancelGesture(): void {
		this.held = null;
		this.polygonPoints = [];
		this.polygonCursor = null;
		this.cursorSlot.clear();
		this.strokeSlot.clear();
	}

	clearHover(): void {
		this.cursorSlot.clear();
	}

	/**
	 * Build edit-time collision overlays for tile layers and `tilemap.collision`.
	 * Map collision shapes are registered in `objects` with `userData.levelId`
	 * so `LevelPicker` and `LevelGizmo` can select, move, scale, and delete them.
	 */
	buildCollisionOverlay(
		payload: LevelSyncPayload,
		tool: BridgeDebugTool,
		objects: Map<string, Object3D>
	): Group | null {
		const map = payload.document.tilemap;
		if (!map) return null;
		const showOverlay = payload.showTileCollision !== false;
		const group = new Group();
		group.name = 'tilemap-collision-overlay';

		if (showOverlay) {
			for (const { shape } of tileLayerCollisionShapes(map)) {
				const corners = polygonToWorld(map, shape.points, OVERLAY_Z - 0.008);
				if (corners.length < 3) continue;
				const color = shape.oneWay ? ONE_WAY_COLOR : TILE_SOLID_COLOR;
				const fill = filledPolygonMesh(corners, color, shape.oneWay ? 0.14 : 0.1, 14);
				if (fill) group.add(fill);
				group.add(closedRingLine(corners, color, 15));
				if (shape.oneWay) {
					const topY = Math.max(...corners.map((c) => c.y));
					const xs = corners.filter((c) => Math.abs(c.y - topY) < 1e-4).map((c) => c.x);
					if (xs.length >= 2) {
						group.add(
							edgeHighlight(
								[
									[
										{ x: Math.min(...xs), y: topY, z: OVERLAY_Z },
										{ x: Math.max(...xs), y: topY, z: OVERLAY_Z },
									],
								],
								ONE_WAY_COLOR
							)
						);
					}
				}
			}
		}

		// Map-space collision bounds remain pickable whenever collision overlay is on or a collision tool is active.
		const showBounds =
			showOverlay ||
			tool === 'collision-box' ||
			tool === 'collision-polygon' ||
			tool === 'collision-vertex';
		if (showBounds) {
			const selectedSet = new Set(payload.selectedIds);
			if (payload.selectedCollisionId) selectedSet.add(payload.selectedCollisionId);
			map.collision.forEach((shape, index) => {
				const id = tileCollisionId(shape, index);
				const worldCorners = polygonToWorld(map, shape.points, OVERLAY_Z);
				if (worldCorners.length < 3) return;
				const xs = worldCorners.map((c) => c.x);
				const ys = worldCorners.map((c) => c.y);
				const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
				const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
				const localCorners = worldCorners.map((c) => ({ x: c.x - cx, y: c.y - cy, z: c.z }));
				const isSelected = selectedSet.has(id);
				const color = isSelected
					? SELECTION_COLOR
					: shape.oneWay
						? ONE_WAY_COLOR
						: COLLISION_SOLID_COLOR;
				const shapeGroup = new Group();
				shapeGroup.name = `tile-collision:${id}`;
				shapeGroup.position.set(cx, cy, 0);
				shapeGroup.userData.levelId = id;
				const fill = filledPolygonMesh(localCorners, color, isSelected ? 0.34 : 0.2, 16);
				if (fill) {
					fill.userData.levelId = id;
					shapeGroup.add(fill);
				}
				const ring = closedRingLine(localCorners, color, 17);
				ring.userData.levelId = id;
				shapeGroup.add(ring);

				if (isSelected || tool === 'collision-vertex') {
					const handlePoints = localCorners.map((c) => ({ x: c.x, y: c.y, z: HANDLE_Z }));
					shapeGroup.add(
						vertexHighlight(handlePoints, isSelected ? SELECTION_COLOR : color, isSelected ? 8 : 6)
					);
				}
				group.add(shapeGroup);
				objects.set(id, shapeGroup);
			});
		}

		return group.children.length > 0 ? group : null;
	}

	pointerDown(
		tool: BridgeDebugTool,
		ray: GizmoRay,
		payload: LevelSyncPayload,
		input: TilemapPointerInput = {}
	): boolean {
		const map = payload.document.tilemap;
		if (!map || !isTilemapTool(tool)) return false;

		if (tool === 'tile-paint' || tool === 'tile-erase') {
			return this.beginTileStroke(map, payload.tileBrush ?? DEFAULT_TILE_BRUSH, tool === 'tile-erase', ray);
		}
		if (tool === 'tile-fill') {
			return this.applyFloodFill(map, payload.tileBrush ?? DEFAULT_TILE_BRUSH, ray);
		}
		if (tool === 'tile-eyedropper') {
			return this.applyEyedropper(map, payload.tileBrush ?? DEFAULT_TILE_BRUSH, ray);
		}
		if (tool === 'collision-box') {
			return this.beginCollisionBox(map, ray);
		}
		if (tool === 'collision-polygon') {
			return this.clickCollisionPolygon(map, ray);
		}
		if (tool === 'collision-vertex') {
			return this.pressCollisionVertex(map, payload, ray, input);
		}
		return false;
	}

	pointerMove(
		tool: BridgeDebugTool,
		ray: GizmoRay,
		payload: LevelSyncPayload
	): boolean {
		const map = payload.document.tilemap;
		if (!map || !this.held) return false;

		if (this.held.kind === 'tile-stroke') {
			const layer = map.layers[this.held.layerIndex];
			if (!layer) return true;
			const xy = rayToXY(ray);
			if (!xy) return true;
			const cell = worldToTileCell(map, layer, xy);
			if (cell) {
				this.recordStrokeCell(map, layer, this.held, cell.col, cell.row);
			}
			return true;
		}
		if (this.held.kind === 'collision-box') {
			const point = this.snappedPixel(map, ray);
			if (!point) return true;
			this.held.current = point;
			this.renderCollisionBoxGhost(map, this.held.start, this.held.current);
			return true;
		}
		if (this.held.kind === 'collision-vertex') {
			const heldVertex = this.held;
			const point = this.snappedPixel(map, ray);
			if (!point) return true;
			const next = heldVertex.current.map((p, idx) =>
				idx === heldVertex.vertexIndex ? { x: point.x, y: point.y } : { ...p }
			);
			heldVertex.current = next;
			heldVertex.moved = true;
			this.renderPolygonGhost(map, next, isConvexTilePolygon(next));
			return true;
		}
		return isTilemapTool(tool);
	}

	pointerUp(ray: GizmoRay, payload: LevelSyncPayload): boolean {
		const map = payload.document.tilemap;
		const held = this.held;
		this.held = null;
		if (!held || !map) return false;

		if (held.kind === 'tile-stroke') {
			this.strokeSlot.clear();
			const layer = map.layers[held.layerIndex];
			if (!layer) return true;
			const changed = [...held.cells.values()].filter(
				(patch) => (layer.cells[patch.row * layer.width + patch.col] ?? 0) !== patch.gid
			);
			if (changed.length > 0) {
				this.host.publishGesture({
					kind: 'tile-paint',
					layerIndex: held.layerIndex,
					cells: changed,
				});
			}
			return true;
		}
		if (held.kind === 'collision-box') {
			const end = this.snappedPixel(map, ray) ?? held.current;
			this.strokeSlot.clear();
			const corners = boxCorners(held.start, end);
			const width = Math.abs(end.x - held.start.x);
			const height = Math.abs(end.y - held.start.y);
			if (width >= 2 && height >= 2 && isConvexTilePolygon(corners)) {
				this.host.publishGesture({
					kind: 'collision-add',
					shape: { points: corners },
				});
			}
			return true;
		}
		if (held.kind === 'collision-vertex') {
			this.strokeSlot.clear();
			if (!held.moved) return true;
			if (!isConvexTilePolygon(held.current)) {
				this.host.publishNotice('Collision polygon must remain convex.');
				return true;
			}
			this.host.publishGesture({
				kind: 'collision-update',
				id: held.id,
				points: held.current,
				...(held.oneWay ? { oneWay: true } : {}),
			});
			return true;
		}
		return false;
	}

	pointerHover(tool: BridgeDebugTool, ray: GizmoRay, payload: LevelSyncPayload): boolean {
		const map = payload.document.tilemap;
		if (!map || !isTilemapTool(tool)) {
			this.cursorSlot.clear();
			return false;
		}
		if (this.held) return true;

		if (tool === 'tile-paint' || tool === 'tile-erase' || tool === 'tile-fill' || tool === 'tile-eyedropper') {
			const active = activeLayerOf(map, payload.tileBrush ?? DEFAULT_TILE_BRUSH);
			const xy = active ? rayToXY(ray) : null;
			const cell = active && xy ? worldToTileCell(map, active.layer, xy) : null;
			if (!active || !cell) {
				this.cursorSlot.clear();
				return true;
			}
			const world = tileCellToWorld(map, active.layer, cell.col, cell.row);
			const corners = rectWorldCorners(world.x, world.y, world.width, world.height, HANDLE_Z);
			const color = tool === 'tile-erase' ? ERASE_COLOR : HOVER_COLOR;
			this.cursorSlot.set(faceHighlight(corners, color, 0.24));
			return true;
		}
		if (tool === 'collision-box') {
			const point = this.snappedPixel(map, ray);
			if (!point) {
				this.cursorSlot.clear();
				return true;
			}
			this.cursorSlot.set(
				vertexHighlight([tilePixelToWorld(map, point, HANDLE_Z)], COLLISION_SOLID_COLOR, 8)
			);
			return true;
		}
		if (tool === 'collision-polygon') {
			const point = this.snappedPixel(map, ray);
			this.polygonCursor = point;
			this.renderInProgressPolygon(map);
			return true;
		}
		if (tool === 'collision-vertex') {
			const hit = this.findCollisionVertex(map, payload, ray);
			if (hit) {
				this.cursorSlot.set(
					vertexHighlight(
						[tilePixelToWorld(map, hit.point, HANDLE_Z + 0.01)],
						HOVER_COLOR,
						10
					)
				);
			} else {
				this.cursorSlot.clear();
			}
			return true;
		}
		this.cursorSlot.clear();
		return true;
	}

	/** Commit the polygon currently being drawn when the user presses Enter. */
	commitPolygon(payload: LevelSyncPayload): boolean {
		const map = payload.document.tilemap;
		if (!map || this.polygonPoints.length < 3) return false;
		const points = this.polygonPoints.map((p) => ({ ...p }));
		this.polygonPoints = [];
		this.polygonCursor = null;
		this.cursorSlot.clear();
		this.strokeSlot.clear();
		if (!isConvexTilePolygon(points)) {
			this.host.publishNotice('Collision polygon must be convex.');
			return true;
		}
		this.host.publishGesture({
			kind: 'collision-add',
			shape: { points },
		});
		return true;
	}

	private snappedPixel(map: LevelTilemap, ray: GizmoRay): TilePoint | null {
		const xy = rayToXY(ray);
		if (!xy) return null;
		const step = this.host.snapStep();
		const snappedWorld = {
			x: snapCoord(xy.x, step),
			y: snapCoord(xy.y, step),
		};
		const px = worldToTilePixel(map, snappedWorld);
		return {
			x: Math.round(px.x),
			y: Math.round(px.y),
		};
	}

	private beginTileStroke(
		map: LevelTilemap,
		brush: TileBrushSettings,
		erase: boolean,
		ray: GizmoRay
	): boolean {
		const active = activeLayerOf(map, brush);
		if (!active) return false;
		const xy = rayToXY(ray);
		if (!xy) return false;
		const cell = worldToTileCell(map, active.layer, xy);
		if (!cell) return false;
		const targetGid = erase ? 0 : encodeTileCell(brush.gid, brush.flipH, brush.flipV, brush.flipD);
		const stroke: Extract<HeldTileAction, { kind: 'tile-stroke' }> = {
			kind: 'tile-stroke',
			layerIndex: active.index,
			erase,
			targetGid,
			cells: new Map(),
		};
		this.held = stroke;
		this.cursorSlot.clear();
		this.recordStrokeCell(map, active.layer, stroke, cell.col, cell.row);
		return true;
	}

	private recordStrokeCell(
		map: LevelTilemap,
		layer: LevelTileLayer,
		stroke: Extract<HeldTileAction, { kind: 'tile-stroke' }>,
		col: number,
		row: number
	): void {
		const key = `${col},${row}`;
		if (stroke.cells.has(key)) return;
		stroke.cells.set(key, { col, row, gid: stroke.targetGid });
		this.renderTileStrokePreview(map, layer, stroke);
	}

	private renderTileStrokePreview(
		map: LevelTilemap,
		layer: LevelTileLayer,
		stroke: Extract<HeldTileAction, { kind: 'tile-stroke' }>
	): void {
		const group = new Group();
		const color = stroke.erase ? ERASE_COLOR : PAINT_PREVIEW_COLOR;
		for (const patch of stroke.cells.values()) {
			const world = tileCellToWorld(map, layer, patch.col, patch.row);
			const corners = rectWorldCorners(world.x, world.y, world.width, world.height, HANDLE_Z);
			const cellHighlight = faceHighlight(corners, color, 0.32);
			if (cellHighlight) group.add(cellHighlight);
		}
		this.strokeSlot.set(group);
	}

	private applyFloodFill(map: LevelTilemap, brush: TileBrushSettings, ray: GizmoRay): boolean {
		const active = activeLayerOf(map, brush);
		if (!active) return false;
		const xy = rayToXY(ray);
		if (!xy) return false;
		const cell = worldToTileCell(map, active.layer, xy);
		if (!cell) return false;
		const targetGid = encodeTileCell(brush.gid, brush.flipH, brush.flipV, brush.flipD);
		const cells = computeFloodFill(active.layer, cell.col, cell.row, targetGid);
		if (cells.length > 0) {
			this.host.publishGesture({
				kind: 'tile-paint',
				layerIndex: active.index,
				cells,
			});
		}
		return true;
	}

	private applyEyedropper(map: LevelTilemap, brush: TileBrushSettings, ray: GizmoRay): boolean {
		const active = activeLayerOf(map, brush);
		if (!active) return false;
		const xy = rayToXY(ray);
		if (!xy) return false;
		const cell = worldToTileCell(map, active.layer, xy);
		if (!cell) return false;
		this.host.publishGesture({
			kind: 'tile-eyedropper',
			layerIndex: active.index,
			col: cell.col,
			row: cell.row,
		});
		return true;
	}

	private beginCollisionBox(map: LevelTilemap, ray: GizmoRay): boolean {
		const start = this.snappedPixel(map, ray);
		if (!start) return false;
		this.held = { kind: 'collision-box', start, current: start };
		this.cursorSlot.clear();
		this.renderCollisionBoxGhost(map, start, start);
		return true;
	}

	private renderCollisionBoxGhost(map: LevelTilemap, start: TilePoint, current: TilePoint): void {
		const corners = polygonToWorld(map, boxCorners(start, current), HANDLE_Z);
		const valid = Math.abs(current.x - start.x) >= 2 && Math.abs(current.y - start.y) >= 2;
		const color = valid ? COLLISION_SOLID_COLOR : INVALID_COLOR;
		const group = new Group();
		const fill = filledPolygonMesh(corners, color, 0.28, 18);
		if (fill) group.add(fill);
		group.add(closedRingLine(corners, color, 19));
		this.strokeSlot.set(group);
	}

	private clickCollisionPolygon(map: LevelTilemap, ray: GizmoRay): boolean {
		const point = this.snappedPixel(map, ray);
		if (!point) return false;
		if (this.polygonPoints.length >= 3 && this.isNearFirstVertex(map, ray, this.polygonPoints[0]!)) {
			const points = this.polygonPoints.map((p) => ({ ...p }));
			this.polygonPoints = [];
			this.polygonCursor = null;
			this.cursorSlot.clear();
			this.strokeSlot.clear();
			if (!isConvexTilePolygon(points)) {
				this.host.publishNotice('Collision polygon must be convex.');
				return true;
			}
			this.host.publishGesture({
				kind: 'collision-add',
				shape: { points },
			});
			return true;
		}
		const last = this.polygonPoints[this.polygonPoints.length - 1];
		if (last && Math.hypot(last.x - point.x, last.y - point.y) < 1) return true;
		this.polygonPoints.push(point);
		this.renderInProgressPolygon(map);
		return true;
	}

	private isNearFirstVertex(map: LevelTilemap, ray: GizmoRay, first: TilePoint): boolean {
		const camera = this.host.camera();
		const viewport = this.host.viewport();
		if (!camera || !viewport) {
			const xy = rayToXY(ray);
			if (!xy) return false;
			const px = worldToTilePixel(map, xy);
			return Math.hypot(px.x - first.x, px.y - first.y) <= map.tileWidth * 0.25;
		}
		const projector = cameraProjector(camera, viewport);
		const pointer = pointerOnScreen(projector, {
			origin: { x: ray.origin.x, y: ray.origin.y, z: ray.origin.z },
			direction: { x: ray.direction.x, y: ray.direction.y, z: ray.direction.z },
		});
		const screenFirst = projector.project(tilePixelToWorld(map, first, HANDLE_Z));
		if (!pointer || !screenFirst) return false;
		return Math.hypot(pointer.x - screenFirst.x, pointer.y - screenFirst.y) <= VERTEX_HIT_PIXELS;
	}

	private renderInProgressPolygon(map: LevelTilemap): void {
		const pts = this.polygonPoints;
		const cursor = this.polygonCursor;
		const group = new Group();
		const all = cursor ? [...pts, cursor] : [...pts];
		if (all.length === 0) {
			this.cursorSlot.clear();
			return;
		}
		const valid = all.length < 3 || isConvexTilePolygon(all);
		const color = valid ? COLLISION_SOLID_COLOR : INVALID_COLOR;
		const worldPts = polygonToWorld(map, all, HANDLE_Z);
		const segments: Array<[BrushVec3, BrushVec3]> = [];
		for (let i = 1; i < worldPts.length; i += 1) {
			segments.push([worldPts[i - 1]!, worldPts[i]!]);
		}
		if (worldPts.length >= 3) {
			segments.push([worldPts[worldPts.length - 1]!, worldPts[0]!]);
			const fill = filledPolygonMesh(worldPts, color, 0.2, 18);
			if (fill) group.add(fill);
		}
		if (segments.length > 0) group.add(edgeHighlight(segments, color));
		group.add(vertexHighlight(worldPts, color, 8));
		this.cursorSlot.set(group);
	}

	private renderPolygonGhost(map: LevelTilemap, points: readonly TilePoint[], valid: boolean): void {
		const worldPts = polygonToWorld(map, points, HANDLE_Z);
		const color = valid ? SELECTION_COLOR : INVALID_COLOR;
		const group = new Group();
		const fill = filledPolygonMesh(worldPts, color, 0.28, 18);
		if (fill) group.add(fill);
		group.add(closedRingLine(worldPts, color, 19));
		group.add(vertexHighlight(worldPts, color, 9));
		this.strokeSlot.set(group);
	}

	private findCollisionVertex(
		map: LevelTilemap,
		payload: LevelSyncPayload,
		ray: GizmoRay
	): { id: string; shape: TileCollision; vertexIndex: number; point: TilePoint } | null {
		const camera = this.host.camera();
		const viewport = this.host.viewport();
		const projector = camera && viewport ? cameraProjector(camera, viewport) : null;
		const pointer = projector
			? pointerOnScreen(projector, {
					origin: { x: ray.origin.x, y: ray.origin.y, z: ray.origin.z },
					direction: { x: ray.direction.x, y: ray.direction.y, z: ray.direction.z },
				})
			: null;
		const xy = rayToXY(ray);
		const px = xy ? worldToTilePixel(map, xy) : null;

		let best: {
			id: string;
			shape: TileCollision;
			vertexIndex: number;
			point: TilePoint;
			dist: number;
			selected: boolean;
		} | null = null;
		const selectedSet = new Set(payload.selectedIds);
		if (payload.selectedCollisionId) selectedSet.add(payload.selectedCollisionId);

		for (let shapeIdx = 0; shapeIdx < map.collision.length; shapeIdx += 1) {
			const shape = map.collision[shapeIdx]!;
			const id = tileCollisionId(shape, shapeIdx);
			const isSelected = selectedSet.has(id);
			for (let vertexIndex = 0; vertexIndex < shape.points.length; vertexIndex += 1) {
				const point = shape.points[vertexIndex]!;
				let dist = Infinity;
				if (projector && pointer) {
					const projected = projector.project(tilePixelToWorld(map, point, HANDLE_Z));
					if (projected) dist = Math.hypot(projected.x - pointer.x, projected.y - pointer.y);
					if (dist > VERTEX_HIT_PIXELS) continue;
				} else if (px) {
					dist = Math.hypot(point.x - px.x, point.y - px.y);
					if (dist > map.tileWidth * 0.35) continue;
				} else {
					continue;
				}
				if (
					!best ||
					(isSelected && !best.selected) ||
					(isSelected === best.selected && dist < best.dist)
				) {
					best = { id, shape, vertexIndex, point, dist, selected: isSelected };
				}
			}
		}

		return best
			? { id: best.id, shape: best.shape, vertexIndex: best.vertexIndex, point: best.point }
			: null;
	}

	private findCollisionEdge(
		map: LevelTilemap,
		ray: GizmoRay
	): { id: string; shape: TileCollision; afterIndex: number; insertPoint: TilePoint } | null {
		const camera = this.host.camera();
		const viewport = this.host.viewport();
		const projector = camera && viewport ? cameraProjector(camera, viewport) : null;
		const pointer = projector
			? pointerOnScreen(projector, {
					origin: { x: ray.origin.x, y: ray.origin.y, z: ray.origin.z },
					direction: { x: ray.direction.x, y: ray.direction.y, z: ray.direction.z },
				})
			: null;
		if (!projector || !pointer) return null;

		let best: {
			id: string;
			shape: TileCollision;
			afterIndex: number;
			insertPoint: TilePoint;
			dist: number;
		} | null = null;

		for (let shapeIdx = 0; shapeIdx < map.collision.length; shapeIdx += 1) {
			const shape = map.collision[shapeIdx]!;
			const id = tileCollisionId(shape, shapeIdx);
			for (let i = 0; i < shape.points.length; i += 1) {
				const a = shape.points[i]!;
				const b = shape.points[(i + 1) % shape.points.length]!;
				const pa = projector.project(tilePixelToWorld(map, a, HANDLE_Z));
				const pb = projector.project(tilePixelToWorld(map, b, HANDLE_Z));
				if (!pa || !pb) continue;
				const { distance, t } = segmentDistance(pointer, pa, pb);
				if (distance > EDGE_HIT_PIXELS) continue;
				if (!best || distance < best.dist) {
					best = {
						id,
						shape,
						afterIndex: i,
						insertPoint: {
							x: Math.round(a.x + (b.x - a.x) * t),
							y: Math.round(a.y + (b.y - a.y) * t),
						},
						dist: distance,
					};
				}
			}
		}

		return best
			? {
					id: best.id,
					shape: best.shape,
					afterIndex: best.afterIndex,
					insertPoint: best.insertPoint,
				}
			: null;
	}

	private pressCollisionVertex(
		map: LevelTilemap,
		payload: LevelSyncPayload,
		ray: GizmoRay,
		input: TilemapPointerInput
	): boolean {
		const hit = this.findCollisionVertex(map, payload, ray);
		if (hit) {
			this.host.publishSelectCollision(hit.id);
			if (input.altKey && input.shiftKey && hit.shape.points.length > 3) {
				const next = hit.shape.points.filter((_, idx) => idx !== hit.vertexIndex);
				if (isConvexTilePolygon(next)) {
					this.host.publishGesture({
						kind: 'collision-update',
						id: hit.id,
						points: next,
						...(hit.shape.oneWay ? { oneWay: true } : {}),
					});
				} else {
					this.host.publishNotice('Removing that vertex would break convexity.');
				}
				return true;
			}
			const original = hit.shape.points.map((p) => ({ ...p }));
			this.held = {
				kind: 'collision-vertex',
				id: hit.id,
				oneWay: hit.shape.oneWay,
				vertexIndex: hit.vertexIndex,
				original,
				current: original.map((p) => ({ ...p })),
				moved: false,
			};
			this.renderPolygonGhost(map, original, true);
			return true;
		}
		if (input.altKey) {
			const edgeHit = this.findCollisionEdge(map, ray);
			if (edgeHit) {
				const next = [...edgeHit.shape.points.map((p) => ({ ...p }))];
				next.splice(edgeHit.afterIndex + 1, 0, edgeHit.insertPoint);
				if (isConvexTilePolygon(next)) {
					this.host.publishSelectCollision(edgeHit.id);
					this.host.publishGesture({
						kind: 'collision-update',
						id: edgeHit.id,
						points: next,
						...(edgeHit.shape.oneWay ? { oneWay: true } : {}),
					});
				} else {
					this.host.publishNotice('Inserted vertex must keep the polygon convex.');
				}
				return true;
			}
		}
		return false;
	}
}
