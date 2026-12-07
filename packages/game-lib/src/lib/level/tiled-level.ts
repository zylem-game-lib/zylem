import type {
	EntityPlacement,
	LevelDocument,
	LevelTileAtlas,
	LevelTilemap,
	TilePoint,
} from '@zylem/bridge';
import { assetManager } from '../core/asset-manager';
import {
	atlasFor,
	collisionShape,
	fail,
	objectPoint,
	positiveInt,
	rectangle,
} from './tiled-format';
import type {
	TiledLayer,
	TiledMap,
	TiledObject,
	TiledProperty,
	TiledTile,
	TiledTileset,
} from './tiled-format';

/** Scale applies to tile art, all authored shapes, and object positions. @public */
export interface TiledLevelOptions {
	/** Map pixels in one world unit. Defaults to the width of a map cell. */
	pixelsPerUnit?: number;
}

/** Resource locations for importing an already decoded Tiled map. @public */
export interface TiledParseOptions extends TiledLevelOptions {
	/** Original map URL. Relative tilesets and file properties resolve against their owning file. */
	source: string | URL;
	/** Read an external JSON tileset. By default the engine loads it through its asset manager. */
	readTileset?: (url: string) => Promise<unknown>;
	/** Replace a resolved image or file URL with its permanent project asset reference. */
	resolveAsset?: (url: string) => string;
}

const ZERO = { x: 0, y: 0 };
const objectId = (id: number) => `tiled-${id}`;
const keepUrl = (url: string) => url;

type ObjectReference = { id: number; where: string };

function properties(
	rows: TiledProperty[] = [],
	base: string,
	where = base,
	refs?: ObjectReference[],
	resolveAsset = keepUrl
): Record<string, unknown> {
	return Object.fromEntries(
		rows.map(({ name, type, value }) => {
			if (['__proto__', 'prototype', 'constructor'].includes(name))
				fail(where, 'invalid property ' + name);
			if (type === 'file' && typeof value === 'string' && value)
				return [name, resolveAsset(new URL(value, base).href)];
			if (type === 'object') {
				if (value === 0) return [name, null];
				if (typeof value !== 'number') fail(where, 'invalid object reference in ' + name);
				const id = positiveInt(value, where);
				refs?.push({ id, where: where + ' property ' + name });
				return [name, objectId(id)];
			}
			return [name, value];
		})
	);
}

function catalogPlacement(
	props: Record<string, unknown>,
	where: string
): Pick<EntityPlacement, 'props' | 'catalog'> {
	const { entityType, ...custom } = props;
	if (typeof entityType !== 'string' || !entityType)
		fail(where, 'Entity needs a string entityType property');
	type Behavior = NonNullable<NonNullable<EntityPlacement['catalog']>['behaviors']>[number];
	const behaviors = new Map<string, Behavior>();
	for (const [key, value] of Object.entries(custom)) {
		if (!key.startsWith('behavior.')) continue;
		const [, source, ...path] = key.split('.');
		if (
			!source ||
			path.some((part) => !part || ['__proto__', 'prototype', 'constructor'].includes(part))
		)
			fail(where, 'invalid behavior property ' + key);
		const spec = behaviors.get(source) ?? ({ source, props: {} } as Behavior);
		behaviors.set(source, spec);
		if (!path.length) {
			if (typeof value !== 'boolean') fail(where, key + ' must be a boolean');
			spec.enabled = value;
		} else {
			let options = spec.props;
			for (const part of path.slice(0, -1)) {
				const inner = (options[part] ??= {});
				if (typeof inner !== 'object' || Array.isArray(inner))
					fail(where, 'conflicting options for ' + key);
				options = inner as Record<string, unknown>;
			}
			options[path[path.length - 1]!] = value;
		}
		delete custom[key];
	}
	return { catalog: { typeId: entityType, behaviors: [...behaviors.values()] }, props: custom };
}

interface AtlasSource {
	atlas: LevelTileAtlas;
	base: string;
	alignment: string;
	tiles: Map<number, TiledTile>;
}

async function readJSON<T>(url: string): Promise<T> {
	try {
		return await assetManager.loadJSON<T>(url);
	} catch (cause) {
		throw new Error('Could not load ' + url, { cause });
	}
}

async function loadAtlas(entry: TiledTileset, mapUrl: string, readTileset: (url: string) => Promise<unknown>, resolveAsset: (url: string) => string): Promise<AtlasSource> {
	const base = entry.source ? new URL(entry.source, mapUrl).href : mapUrl;
	if (entry.source && /\.tsx$/i.test(new URL(base).pathname))
		fail(base, 'export the external tileset as .tsj');
	const set = entry.source ? await readTileset(base) as TiledTileset : entry;
	if (typeof set?.image !== 'string' || !set.image || (set.tilerendersize && set.tilerendersize !== 'tile'))
		fail(base, 'expected an image atlas rendered at tile size');
	const atlas: LevelTileAtlas = {
		firstGid: positiveInt(entry.firstgid!, base),
		count: positiveInt(set.tilecount, base),
		columns: positiveInt(set.columns, base),
		image: resolveAsset(new URL(set.image, base).href),
		imageWidth: positiveInt(set.imagewidth, base),
		imageHeight: positiveInt(set.imageheight, base),
		width: positiveInt(set.tilewidth, base),
		height: positiveInt(set.tileheight, base),
		margin: set.margin ?? 0,
		spacing: set.spacing ?? 0,
		offset: set.tileoffset ?? ZERO,
		collision: {},
	};
	const rows = Math.ceil(atlas.count / atlas.columns);
	if (
		atlas.margin < 0 ||
		atlas.spacing < 0 ||
		atlas.margin + atlas.columns * atlas.width + (atlas.columns - 1) * atlas.spacing >
			atlas.imageWidth ||
		atlas.margin + rows * atlas.height + (rows - 1) * atlas.spacing > atlas.imageHeight
	)
		fail(base, 'atlas cells extend outside the image');
	const tiles = new Map<number, TiledTile>();
	for (const tile of set.tiles ?? []) {
		const where = `${base} tile ${tile.id}`;
		if (!Number.isInteger(tile.id) || tile.id < 0 || tile.id >= atlas.count || tiles.has(tile.id))
			fail(where, 'invalid or duplicate local tile ID');
		if (tile.animation) fail(where, 'animated tiles are unsupported');
		tiles.set(tile.id, tile);
		const kind = properties(tile.properties, base).collision;
		if (kind !== undefined && kind !== 'solid' && kind !== 'oneWay')
			fail(where, 'unknown collision property');
		if (kind) atlas.collision[tile.id] = { full: kind };
		else if (tile.objectgroup) {
			const offset = { x: tile.objectgroup.offsetx ?? 0, y: tile.objectgroup.offsety ?? 0 };
			const shapes = tile.objectgroup.objects.map((shape) => {
				const shapeContext = where + ' collision object ' + shape.id;
				const mode = properties(shape.properties, base).collision;
				if (mode !== undefined && mode !== 'solid' && mode !== 'oneWay')
					fail(shapeContext, 'unknown collision property');
				return collisionShape(shape, offset, mode === 'oneWay', shapeContext);
			});
			const only = shapes.length === 1 ? shapes[0] : undefined;
			const fillsTile =
				only?.points.length === 4 &&
				rectangle(atlas.width, atlas.height).every((corner) =>
					only.points.some((p) => p.x === corner.x && p.y === corner.y)
				);
			atlas.collision[tile.id] = fillsTile
				? { full: only.oneWay ? 'oneWay' : 'solid' }
				: { shapes };
		}
	}
	return { atlas, tiles, base, alignment: set.objectalignment ?? 'unspecified' };
}

interface LayerStyle {
	offset: TilePoint;
	visible: boolean;
	opacity: number;
	tint: number;
}

function layerStyle(
	layer: TiledLayer,
	parent: LayerStyle,
	map: LevelTilemap,
	where: string
): LayerStyle {
	if (
		(layer.parallaxx ?? 1) !== 1 ||
		(layer.parallaxy ?? 1) !== 1 ||
		(layer.mode && layer.mode !== 'normal')
	)
		fail(where, 'parallax and custom blend modes are unsupported');
	const hex = layer.tintcolor ?? '#ffffff';
	if (!/^#(?:[a-f\d]{6}|[a-f\d]{8})$/i.test(hex)) fail(where, 'invalid layer tint');
	const tint = parseInt(hex.slice(-6), 16);
	const channel = (shift: number) =>
		Math.round((((parent.tint >> shift) & 255) * ((tint >> shift) & 255)) / 255);
	return {
		offset: {
			x: parent.offset.x + (layer.x ?? 0) * map.tileWidth + (layer.offsetx ?? 0),
			y: parent.offset.y + (layer.y ?? 0) * map.tileHeight + (layer.offsety ?? 0),
		},
		visible: parent.visible && (layer.visible ?? true),
		opacity:
			parent.opacity *
			(layer.opacity ?? 1) *
			(hex.length === 9 ? parseInt(hex.slice(1, 3), 16) / 255 : 1),
		tint: (channel(16) << 16) | (channel(8) << 8) | channel(0),
	};
}

function importObject(
	object: TiledObject,
	offset: TilePoint,
	map: LevelTilemap,
	sources: AtlasSource[],
	where: string,
	refs: ObjectReference[],
	resolveAsset: (url: string) => string
): EntityPlacement | undefined {
	if (object.template) fail(where, 'detach object templates on export');
	if (![object.x, object.y, object.rotation ?? 0].every(Number.isFinite))
		fail(where, 'invalid object pose');
	const atlas = object.gid ? atlasFor(map.atlases, object.gid) : undefined;
	if (object.gid && !atlas) fail(where, 'tile object refers to an unknown tile');
	const source = atlas && sources.find((s) => s.atlas === atlas);
	const tile = source && source.tiles.get((object.gid! & 0x0fffffff) - source.atlas.firstGid);
	const role = object.type || object.class || tile?.type || tile?.class;
	const overridden = new Set(object.properties?.map((property) => property.name));
	const inherited = tile?.properties?.filter((property) => !overridden.has(property.name));
	const props = {
		...properties(inherited, source?.base ?? map.source, where, refs, resolveAsset),
		...properties(object.properties, map.source, where, refs, resolveAsset),
	};
	if (
		role === 'Solid' ||
		(!role && (props.collision === 'oneWay' || props.collision === 'solid'))
	) {
		if (
			props.collision !== undefined &&
			props.collision !== 'solid' &&
			props.collision !== 'oneWay'
		)
			fail(where, 'unknown collision property');
		map.collision.push({
			...collisionShape(object, offset, props.collision === 'oneWay', where),
			id: objectId(object.id),
		});
		return;
	}
	if (role !== 'Zone' && role !== 'Spawn' && role !== 'Entity')
		fail(where, 'expected a Spawn, Zone, Entity or Solid object');
	if (role === 'Zone') collisionShape(object, offset, false, where);
	if (role === 'Zone' && object.polygon) fail(where, 'Zone requires a rectangle');
	if (role !== 'Zone' && !object.point && !(role === 'Entity' && atlas))
		fail(where, role + ' requires a point or entity tile');
	const width = object.width ?? atlas?.width ?? 0,
		height = object.height ?? atlas?.height ?? 0;
	let local = role === 'Zone' ? { x: width / 2, y: height / 2 } : ZERO;
	let rotation = (-(object.rotation ?? 0) * Math.PI) / 180;
	let scale: { x: number; y: number; z: number } | undefined;
	if (atlas && source) {
		const align = source.alignment === 'unspecified' ? 'bottomleft' : source.alignment;
		local = {
			x:
				(align.includes('left') ? width / 2 : align.includes('right') ? -width / 2 : 0) +
				(atlas.offset.x * width) / atlas.width,
			y:
				(align.includes('top') ? height / 2 : align.includes('bottom') ? -height / 2 : 0) +
				(atlas.offset.y * height) / atlas.height,
		};
		const cell = object.gid!;
		let sx = cell & 0x80000000 ? -1 : 1,
			sy = cell & 0x40000000 ? -1 : 1;
		if (cell & 0x20000000) {
			rotation -= Math.PI / 2;
			[sx, sy] = [sy, -sx];
			local.x += (height - width) / 2;
			local.y += (height - width) / 2;
		}
		scale = { x: (sx * width) / atlas.width, y: (sy * height) / atlas.height, z: 1 };
	}
	const center = objectPoint(object, local, offset);
	const p = map.pixelsPerUnit;
	const pose = {
		position: { x: center.x / p, y: -center.y / p, z: 0 },
		...(rotation && { rotation: { x: 0, y: 0, z: rotation } }),
		...(scale && { scale }),
	};
	if (role === 'Zone') props.size = { x: width / p, y: height / p, z: 1 };
	return {
		id: objectId(object.id),
		name: object.name ?? '',
		pose,
		typeId: role === 'Entity' ? 'catalog' : role.toLowerCase(),
		...(role === 'Entity' ? catalogPlacement(props, where) : { props }),
	};
}

function tiledMap(input: unknown, source: string): TiledMap {
	const data = input as TiledMap;
	if (data?.type !== 'map' || data.orientation !== 'orthogonal' || data.infinite)
		fail(source, 'expected a finite orthogonal Tiled JSON map');
	if (!Array.isArray(data.tilesets) || !Array.isArray(data.layers))
		fail(source, 'expected tilesets and layers arrays');
	return data;
}

/** Warm the map and external tileset JSON for a later loadTiledLevel call during a stage change. @public */
export async function preloadTiledLevel(url: string | URL): Promise<void> {
	const source = new URL(url, globalThis.document?.baseURI).href;
	const data = tiledMap(await readJSON(source), source);
	await Promise.all(data.tilesets.map(entry =>
		entry.source ? readJSON(new URL(entry.source, source).href) : undefined));
}

/** Import a finite orthogonal Tiled JSON map for Stage.playLevel. @public */
export async function loadTiledLevel(
	url: string | URL,
	options: TiledLevelOptions = {}
): Promise<LevelDocument> {
	const source = new URL(url, globalThis.document?.baseURI).href;
	return parseTiledLevel(await readJSON(source), { ...options, source });
}

/** Convert decoded Tiled JSON into the same editable v2 LevelDocument that Stage.playLevel accepts. @public */
export async function parseTiledLevel(input: unknown, options: TiledParseOptions): Promise<LevelDocument> {
	const source = new URL(options.source, globalThis.document?.baseURI).href;
	const data = tiledMap(input, source);
	const tileWidth = positiveInt(data.tilewidth, source),
		tileHeight = positiveInt(data.tileheight, source);
	const pixelsPerUnit = options.pixelsPerUnit ?? tileWidth;
	if (!Number.isFinite(pixelsPerUnit) || pixelsPerUnit <= 0)
		fail(source, 'pixelsPerUnit must be positive');
	const renderOrder = data.renderorder ?? 'right-down';
	if (!['right-down', 'right-up', 'left-down', 'left-up'].includes(renderOrder))
		fail(source, 'invalid render order');
	const { readTileset = readJSON, resolveAsset = keepUrl } = options;
	const sources = await Promise.all(data.tilesets.map((entry) => loadAtlas(entry, source, readTileset, resolveAsset)));
	const map: LevelTilemap = {
		source,
		pixelsPerUnit,
		tileWidth,
		tileHeight,
		renderOrder: renderOrder as LevelTilemap['renderOrder'],
		atlases: sources.map((s) => s.atlas).sort((a, b) => a.firstGid - b.firstGid),
		layers: [],
		collision: [],
	};
	for (let i = 1; i < map.atlases.length; i++) {
		const previous = map.atlases[i - 1]!;
		if (map.atlases[i]!.firstGid < previous.firstGid + previous.count)
			fail(source, 'overlapping tileset GID ranges');
	}
	const entities: EntityPlacement[] = [];
	const ids = new Set<number>();
	const references: ObjectReference[] = [];
	let order = 0,
		actorOrder: number | undefined;
	function visit(layer: TiledLayer, parent: LayerStyle, path: string): void {
		const where = path + '/' + layer.name;
		const style = layerStyle(layer, parent, map, where);
		if (layer.type === 'group') {
			for (const child of layer.layers ?? []) visit(child, style, where);
		} else if (layer.type === 'tilelayer') {
			if (!Array.isArray(layer.data) || layer.compression)
				fail(where, 'use JSON tile arrays (CSV in Tiled)');
			if (layer.data.length !== positiveInt(layer.width, where) * positiveInt(layer.height, where))
				fail(where, 'invalid tile count');
			for (const cell of new Set(layer.data)) {
				if (
					!Number.isInteger(cell) ||
					cell < 0 ||
					cell > 0xffffffff ||
					(cell && !atlasFor(map.atlases, cell))
				)
					fail(where, 'invalid tile GID ' + cell);
			}
			map.layers.push({
				name: layer.name,
				width: layer.width,
				height: layer.height,
				cells: [...layer.data],
				...style,
				tint: '#' + style.tint.toString(16).padStart(6, '0'),
				order: order++,
			});
		} else if (layer.type === 'objectgroup') {
			for (const object of layer.objects ?? []) {
				const location = `${where} object ${object.id} (${object.name ?? ''})`;
				if (ids.has(object.id)) fail(location, 'duplicate object ID');
				ids.add(positiveInt(object.id, location));
				const entry = importObject(object, style.offset, map, sources, location, references, resolveAsset);
				if (entry) {
					entities.push(entry);
					actorOrder ??= order;
				}
			}
			order++;
		} else fail(where, 'unsupported layer type ' + layer.type);
	}
	for (const layer of data.layers)
		visit(layer, { offset: ZERO, tint: 0xffffff, visible: true, opacity: 1 }, source);
	for (const ref of references)
		if (!ids.has(ref.id)) fail(ref.where, 'unknown object ID ' + ref.id);
	for (const layer of map.layers) layer.order -= actorOrder ?? order;
	return { version: 2, solids: [], doodads: [], entities, tilemap: map };
}
