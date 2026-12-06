import type { LevelTileAtlas, TileCollision, TilePoint } from '@zylem/bridge';

export interface TiledProperty {
	name: string;
	type?: string;
	value: unknown;
}

export interface TiledObject {
	id: number;
	name?: string;
	type?: string;
	class?: string;
	x: number;
	y: number;
	width?: number;
	height?: number;
	rotation?: number;
	gid?: number;
	point?: boolean;
	polygon?: TilePoint[];
	polyline?: TilePoint[];
	ellipse?: boolean;
	capsule?: boolean;
	text?: unknown;
	template?: string;
	properties?: TiledProperty[];
}

export interface TiledLayer {
	type: string;
	name: string;
	x?: number;
	y?: number;
	offsetx?: number;
	offsety?: number;
	visible?: boolean;
	opacity?: number;
	tintcolor?: string;
	parallaxx?: number;
	parallaxy?: number;
	mode?: string;
	width: number;
	height: number;
	data?: number[];
	compression?: string;
	layers?: TiledLayer[];
	objects?: TiledObject[];
}

export interface TiledTile {
	id: number;
	type?: string;
	class?: string;
	properties?: TiledProperty[];
	objectgroup?: { objects: TiledObject[]; offsetx?: number; offsety?: number };
	animation?: unknown;
}

export interface TiledTileset {
	source?: string;
	firstgid?: number;
	image: string;
	tilewidth: number;
	tileheight: number;
	imagewidth: number;
	imageheight: number;
	tilecount: number;
	columns: number;
	margin?: number;
	spacing?: number;
	tileoffset?: TilePoint;
	objectalignment?: string;
	tilerendersize?: string;
	tiles?: TiledTile[];
}

export interface TiledMap {
	type: string;
	orientation: string;
	infinite?: boolean;
	tilewidth: number;
	tileheight: number;
	width: number;
	height: number;
	renderorder?: string;
	tilesets: TiledTileset[];
	layers: TiledLayer[];
}

export function fail(where: string, message: string): never {
	throw new Error(`${where}: ${message}`);
}

export function positiveInt(value: number, where: string): number {
	if (!Number.isSafeInteger(value) || value < 1) fail(where, 'expected a positive integer');
	return value;
}

export function rectangle(width: number, height: number): TilePoint[] {
	return [
		{ x: 0, y: 0 },
		{ x: width, y: 0 },
		{ x: width, y: height },
		{ x: 0, y: height },
	];
}

/** Rotate clockwise in Tiled pixel space, around an object's anchor. */
export function objectPoint(object: TiledObject, point: TilePoint, offset: TilePoint): TilePoint {
	const angle = ((object.rotation ?? 0) * Math.PI) / 180;
	return {
		x: offset.x + object.x + point.x * Math.cos(angle) - point.y * Math.sin(angle),
		y: offset.y + object.y + point.x * Math.sin(angle) + point.y * Math.cos(angle),
	};
}

export function collisionShape(
	object: TiledObject,
	offset: TilePoint,
	oneWay: boolean,
	where: string
): TileCollision {
	if (
		object.ellipse ||
		object.capsule ||
		object.polyline ||
		object.gid ||
		object.point ||
		object.text ||
		object.template
	)
		fail(where, 'collision requires a rectangle or convex polygon');
	if (oneWay && (object.rotation || object.polygon))
		fail(where, 'one-way ledges require a horizontal rectangle');
	const points = object.polygon ?? rectangle(object.width ?? 0, object.height ?? 0);
	if (points.length < 3 || points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)))
		fail(where, 'invalid polygon');
	let winding = 0;
	for (let i = 0; i < points.length; i++) {
		const a = points[i]!,
			b = points[(i + 1) % points.length]!;
		// Every vertex of a convex polygon lies on the same side of each edge.
		// Checking the next vertex alone also accepts self-intersecting stars.
		for (const point of points) {
			const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
			if (Math.abs(cross) < 1e-10) continue;
			const side = Math.sign(cross);
			if (winding && side !== winding) fail(where, 'collision polygon must be convex');
			winding = side;
		}
	}
	if (!winding) fail(where, 'collision shape has zero area');
	return {
		points: points.map((point) => objectPoint(object, point, offset)),
		...(oneWay && { oneWay }),
	};
}

const HORIZONTAL = 0x80000000,
	VERTICAL = 0x40000000,
	DIAGONAL = 0x20000000;

export function atlasFor(atlases: LevelTileAtlas[], cell: number): LevelTileAtlas | undefined {
	const gid = cell & 0x0fffffff;
	return atlases.findLast((atlas) => atlas.firstGid <= gid && gid < atlas.firstGid + atlas.count);
}

/** Transform art and collision around the cell's bottom-left anchor. */
export function cellPoint(
	point: TilePoint,
	atlas: LevelTileAtlas,
	cell: number,
	left: number,
	bottom: number
): TilePoint {
	const diagonal = (cell & DIAGONAL) !== 0;
	const width = diagonal ? atlas.height : atlas.width;
	const height = diagonal ? atlas.width : atlas.height;
	const x = diagonal ? point.y : point.x;
	const y = diagonal ? point.x : point.y;
	return {
		x: left + atlas.offset.x + (cell & HORIZONTAL ? width - x : x),
		y: bottom + atlas.offset.y - height + (cell & VERTICAL ? height - y : y),
	};
}
