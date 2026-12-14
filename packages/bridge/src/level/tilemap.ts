/** Pixel coordinates with the origin at the top left. */
export interface TilePoint {
	x: number;
	y: number;
}

/** Convex polygon in tile-local or map pixels. A one-way rectangle uses its upper edge. */
export interface TileCollision {
	points: TilePoint[];
	oneWay?: boolean;
	id?: string;
}

export interface LevelTileAtlas {
	firstGid: number;
	count: number;
	columns: number;
	image: string;
	imageWidth: number;
	imageHeight: number;
	width: number;
	height: number;
	margin: number;
	spacing: number;
	offset: TilePoint;
	/** Sheet-local IDs. Full cells can be combined into a single collider. */
	collision: Record<number, { full?: 'solid' | 'oneWay'; shapes?: TileCollision[] }>;
}

export interface LevelTileLayer {
	name: string;
	width: number;
	height: number;
	/** Unsigned GIDs with orthogonal flip flags. Zero denotes an empty cell. */
	cells: number[];
	offset: TilePoint;
	visible: boolean;
	opacity: number;
	tint: string;
	order: number;
}

export interface LevelTilemap {
	source: string;
	pixelsPerUnit: number;
	tileWidth: number;
	tileHeight: number;
	renderOrder: 'right-down' | 'right-up' | 'left-down' | 'left-up';
	atlases: LevelTileAtlas[];
	layers: LevelTileLayer[];
	/** Object-layer collision shapes in absolute map pixels. */
	collision: TileCollision[];
}

/** Tiled orthogonal flip bits stored in the top 3 bits of an unsigned 32-bit cell GID. */
export const TILE_FLIP_H = 0x80000000;
export const TILE_FLIP_V = 0x40000000;
export const TILE_FLIP_D = 0x20000000;
export const TILE_GID_MASK = 0x0fffffff;

export type TileAtlasCollisionSpec = 'none' | 'solid' | 'oneWay';

export interface TileBrushSettings {
	layerIndex: number;
	/** Base GID (without flip flags). Zero erases. */
	gid: number;
	flipH: boolean;
	flipV: boolean;
	flipD: boolean;
}

export const DEFAULT_TILE_BRUSH: TileBrushSettings = {
	layerIndex: 0,
	gid: 1,
	flipH: false,
	flipV: false,
	flipD: false,
};

export interface TileCellPatch {
	col: number;
	row: number;
	/** Full unsigned GID including flip flags. Zero clears the cell. */
	gid: number;
}

export interface DecodedTileCell {
	gid: number;
	flipH: boolean;
	flipV: boolean;
	flipD: boolean;
}

export function encodeTileCell(
	gid: number,
	flipH = false,
	flipV = false,
	flipD = false
): number {
	const base = gid & TILE_GID_MASK;
	if (base <= 0) return 0;
	let value = base;
	if (flipH) value |= TILE_FLIP_H;
	if (flipV) value |= TILE_FLIP_V;
	if (flipD) value |= TILE_FLIP_D;
	return value >>> 0;
}

export function decodeTileCell(cell: number): DecodedTileCell {
	const unsigned = cell >>> 0;
	return {
		gid: unsigned & TILE_GID_MASK,
		flipH: (unsigned & TILE_FLIP_H) !== 0,
		flipV: (unsigned & TILE_FLIP_V) !== 0,
		flipD: (unsigned & TILE_FLIP_D) !== 0,
	};
}

/** Rotate orthogonal Tiled flip flags 90° clockwise in screen/map pixel space. */
export function rotateTileFlagsCW(
	flipH: boolean,
	flipV: boolean,
	flipD: boolean
): { flipH: boolean; flipV: boolean; flipD: boolean } {
	return {
		flipH: !flipV,
		flipV: flipH,
		flipD: !flipD,
	};
}

export function atlasForGid(
	atlases: readonly LevelTileAtlas[],
	cell: number
): LevelTileAtlas | undefined {
	const gid = (cell >>> 0) & TILE_GID_MASK;
	if (gid === 0) return undefined;
	for (let i = atlases.length - 1; i >= 0; i -= 1) {
		const atlas = atlases[i]!;
		if (atlas.firstGid <= gid && gid < atlas.firstGid + atlas.count) return atlas;
	}
	return undefined;
}

export function worldToTilePixel(
	map: Pick<LevelTilemap, 'pixelsPerUnit'>,
	world: { x: number; y: number }
): TilePoint {
	const x = world.x * map.pixelsPerUnit;
	const y = -world.y * map.pixelsPerUnit;
	return {
		x: x === 0 ? 0 : x,
		y: y === 0 ? 0 : y,
	};
}

export function tilePixelToWorld(
	map: Pick<LevelTilemap, 'pixelsPerUnit'>,
	point: TilePoint,
	z = 0
): { x: number; y: number; z: number } {
	const x = point.x / map.pixelsPerUnit;
	const y = -point.y / map.pixelsPerUnit;
	return {
		x: x === 0 ? 0 : x,
		y: y === 0 ? 0 : y,
		z: z === 0 ? 0 : z,
	};
}

export function worldToTileCell(
	map: Pick<LevelTilemap, 'pixelsPerUnit' | 'tileWidth' | 'tileHeight'>,
	layer: Pick<LevelTileLayer, 'width' | 'height' | 'offset'>,
	world: { x: number; y: number }
): { col: number; row: number } | null {
	const pixel = worldToTilePixel(map, world);
	const col = Math.floor((pixel.x - layer.offset.x) / map.tileWidth);
	const row = Math.floor((pixel.y - layer.offset.y) / map.tileHeight);
	if (col < 0 || row < 0 || col >= layer.width || row >= layer.height) return null;
	return { col, row };
}

export function tileCellToWorld(
	map: Pick<LevelTilemap, 'pixelsPerUnit' | 'tileWidth' | 'tileHeight'>,
	layer: Pick<LevelTileLayer, 'offset'>,
	col: number,
	row: number
): { x: number; y: number; width: number; height: number } {
	const width = map.tileWidth / map.pixelsPerUnit;
	const height = map.tileHeight / map.pixelsPerUnit;
	const left = (layer.offset.x + col * map.tileWidth) / map.pixelsPerUnit;
	const top = -(layer.offset.y + row * map.tileHeight) / map.pixelsPerUnit;
	return {
		x: left + width / 2,
		y: top - height / 2,
		width,
		height,
	};
}

/** True when `points` form a non-degenerate, non-self-intersecting convex polygon. */
export function isConvexTilePolygon(points: readonly TilePoint[]): boolean {
	if (points.length < 3) return false;
	for (const point of points) {
		if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
	}
	let winding = 0;
	for (let i = 0; i < points.length; i += 1) {
		const a = points[i]!;
		const b = points[(i + 1) % points.length]!;
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		if (Math.hypot(dx, dy) < 1e-6) return false;
		for (const point of points) {
			const cross = dx * (point.y - a.y) - dy * (point.x - a.x);
			if (Math.abs(cross) < 1e-6) continue;
			const side = Math.sign(cross);
			if (winding && side !== winding) return false;
			winding = side;
		}
	}
	return winding !== 0;
}

export function tileCollisionBounds(shape: Pick<TileCollision, 'points'>): {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
} {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const p of shape.points) {
		if (p.x < minX) minX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.x > maxX) maxX = p.x;
		if (p.y > maxY) maxY = p.y;
	}
	return { minX, minY, maxX, maxY };
}

export function tileCollisionId(shape: TileCollision, index: number): string {
	return shape.id && shape.id.trim().length > 0 ? shape.id : `tile-col-${index}`;
}

export function ensureCollisionIds(collision: readonly TileCollision[]): TileCollision[] {
	const seen = new Set<string>();
	return collision.map((shape, index) => {
		let id = tileCollisionId(shape, index);
		let suffix = 1;
		while (seen.has(id)) {
			id = `tile-col-${index}-${suffix}`;
			suffix += 1;
		}
		seen.add(id);
		return {
			...shape,
			id,
			points: shape.points.map((point) => ({ x: point.x, y: point.y })),
		};
	});
}
