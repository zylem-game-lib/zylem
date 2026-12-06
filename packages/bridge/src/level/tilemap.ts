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
