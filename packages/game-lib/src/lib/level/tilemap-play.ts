import {
	BufferGeometry,
	ClampToEdgeWrapping,
	DoubleSide,
	Float32BufferAttribute,
	Group,
	Mesh,
	MeshBasicMaterial,
	NearestFilter,
	SRGBColorSpace,
	type Texture,
} from 'three';
import type {
	LevelTileAtlas,
	LevelTileLayer,
	LevelTilemap,
	TileCollision,
	TilePoint,
} from '@zylem/bridge';
import type { SimulationColliderDefinition } from '@zylem/behaviors/core';
import { assetManager } from '../core/asset-manager';
import { atlasFor, cellPoint, rectangle } from './tiled-format';

const CHUNK = 32;
const chunkKey = (col: number, row: number) =>
	Math.floor(col / CHUNK) + ',' + Math.floor(row / CHUNK);

function shapeCollider(shape: TileCollision, scale: number): SimulationColliderDefinition {
	const points = shape.points;
	const xs = points.map((p) => p.x / scale),
		ys = points.map((p) => -p.y / scale);
	const x0 = Math.min(...xs),
		x1 = Math.max(...xs),
		y0 = Math.min(...ys),
		y1 = Math.max(...ys);
	if (
		shape.oneWay ||
		(points.length === 4 &&
			xs.every((x) => x === x0 || x === x1) &&
			ys.every((y) => y === y0 || y === y1))
	) {
		return {
			shape: {
				type: 'box',
				halfExtents: [(x1 - x0) / 2, (y1 - y0) / 2, 0.5],
				...(shape.oneWay && { oneWay: true }),
			},
			offset: [(x1 + x0) / 2, (y1 + y0) / 2, 0],
		};
	}
	const vertices = new Float32Array(points.length * 6);
	for (let i = 0; i < points.length; i++)
		vertices.set([xs[i]!, ys[i]!, -0.5, xs[i]!, ys[i]!, 0.5], i * 6);
	return { shape: { type: 'convexHull', vertices } };
}

/** Merged per-tile collision shapes from tile layers (excluding `map.collision`), in map pixels. */
export function tileLayerCollisionShapes(
	map: LevelTilemap
): Array<{ chunk: string; shape: TileCollision }> {
	const result: Array<{ chunk: string; shape: TileCollision }> = [];
	for (const layer of map.layers) {
		const full = new Uint8Array(layer.cells.length);
		for (let i = 0; i < layer.cells.length; i++) {
			const cell = layer.cells[i]!;
			if (!cell) continue;
			const atlas = atlasFor(map.atlases, cell);
			if (!atlas) continue;
			const spec = atlas.collision[(cell & 0x0fffffff) - atlas.firstGid];
			if (!spec) continue;
			const col = i % layer.width,
				row = Math.floor(i / layer.width);
			const left = layer.offset.x + col * map.tileWidth,
				bottom = layer.offset.y + (row + 1) * map.tileHeight;
			const sameGrid =
				atlas.width === map.tileWidth &&
				atlas.height === map.tileHeight &&
				!atlas.offset.x &&
				!atlas.offset.y &&
				(!(cell & 0x20000000) || atlas.width === atlas.height);
			if (spec.full && sameGrid) {
				full[i] = spec.full === 'oneWay' ? 2 : 1;
				continue;
			}
			const shapes = spec.full
				? [{ points: rectangle(atlas.width, atlas.height), oneWay: spec.full === 'oneWay' }]
				: (spec.shapes ?? []);
			for (const shape of shapes)
				result.push({
					chunk: chunkKey(col, row),
					shape: {
						oneWay: shape.oneWay,
						points: shape.points.map((point) => cellPoint(point, atlas, cell, left, bottom)),
					},
				});
		}
		for (let i = 0; i < full.length; i++) {
			const kind = full[i];
			if (!kind) continue;
			const col = i % layer.width,
				row = Math.floor(i / layer.width);
			const limitX = Math.min(layer.width - col, CHUNK - (col % CHUNK));
			const limitY = kind === 2 ? 1 : Math.min(layer.height - row, CHUNK - (row % CHUNK));
			let w = 1,
				h = 1;
			while (w < limitX && full[i + w] === kind) w++;
			while (
				h < limitY &&
				full.subarray(i + h * layer.width, i + h * layer.width + w).every((v) => v === kind)
			)
				h++;
			for (let y = 0; y < h; y++) full.fill(0, i + y * layer.width, i + y * layer.width + w);
			const points = rectangle(w * map.tileWidth, h * map.tileHeight).map((p) => ({
				x: layer.offset.x + col * map.tileWidth + p.x,
				y: layer.offset.y + row * map.tileHeight + p.y,
			}));
			result.push({
				chunk: chunkKey(col, row),
				shape: { points, oneWay: kind === 2 },
			});
		}
	}
	return result;
}

/** Build compound static bodies by chunk. Full cells merge within each tile layer. */
export function tilemapCollision(map: LevelTilemap): SimulationColliderDefinition[][] {
	const groups = new Map<string, SimulationColliderDefinition[]>();
	const add = (key: string, shape: TileCollision) => {
		if (shape.points.length < 3) return;
		let group = groups.get(key);
		if (!group) groups.set(key, (group = []));
		group.push(shapeCollider(shape, map.pixelsPerUnit));
	};
	for (const shape of map.collision) {
		const first = shape.points[0];
		if (!first) continue;
		add(chunkKey(first.x / map.tileWidth, first.y / map.tileHeight), shape);
	}
	for (const { chunk, shape } of tileLayerCollisionShapes(map)) {
		add(chunk, shape);
	}
	return [...groups.values()];
}

interface Batch {
	atlas: LevelTileAtlas;
	position: number[];
	uv: number[];
	indices: number[];
}

function layerBatches(map: LevelTilemap, layer: LevelTileLayer): Batch[] {
	const grouped = new Map<string, Batch>();
	const batches: Batch[] = [];
	// Overhanging tiles require Tiled's painter order even across chunk boundaries.
	const overlaps =
		map.atlases.some(
			(a) => a.width !== map.tileWidth || a.height !== map.tileHeight || a.offset.x || a.offset.y
		) ||
		(map.tileWidth !== map.tileHeight && layer.cells.some((cell) => cell & 0x20000000));
	let lastKey: string | undefined;
	for (let i = 0; i < layer.cells.length; i++) {
		let col = i % layer.width,
			row = Math.floor(i / layer.width);
		if (map.renderOrder.startsWith('left')) col = layer.width - 1 - col;
		if (map.renderOrder.endsWith('up')) row = layer.height - 1 - row;
		const cell = layer.cells[row * layer.width + col]!;
		if (!cell) continue;
		const atlas = atlasFor(map.atlases, cell);
		if (!atlas) continue;
		const key = chunkKey(col, row) + ':' + atlas.firstGid;
		let batch = overlaps
			? lastKey === key
				? batches[batches.length - 1]
				: undefined
			: grouped.get(key);
		if (!batch) {
			batch = { atlas, position: [], uv: [], indices: [] };
			batches.push(batch);
			grouped.set(key, batch);
		}
		lastKey = key;
		const local = (cell & 0x0fffffff) - atlas.firstGid;
		const imageX = atlas.margin + (local % atlas.columns) * (atlas.width + atlas.spacing);
		const imageY =
			atlas.margin + Math.floor(local / atlas.columns) * (atlas.height + atlas.spacing);
		const left = col * map.tileWidth + layer.offset.x,
			bottom = (row + 1) * map.tileHeight + layer.offset.y;
		const start = batch.position.length / 3;
		for (const p of rectangle(atlas.width, atlas.height)) {
			const world = cellPoint(p, atlas, cell, left, bottom);
			batch.position.push(world.x / map.pixelsPerUnit, -world.y / map.pixelsPerUnit, 0);
			batch.uv.push((imageX + p.x) / atlas.imageWidth, 1 - (imageY + p.y) / atlas.imageHeight);
		}
		batch.indices.push(start, start + 2, start + 1, start, start + 3, start + 2);
	}
	return batches;
}

export interface TilemapVisual {
	root: Group;
	textures: Map<string, Texture>;
	dispose(keepTextures?: boolean): void;
}

function assembleVisual(
	layers: Array<{ layer: LevelTileLayer; batches: Batch[] }>,
	textures: Map<string, Texture>
): TilemapVisual {
	const root = new Group();
	root.name = 'level-tilemap';
	const materials = new Set<MeshBasicMaterial>();
	const geometries: BufferGeometry[] = [];
	const dispose = (keepTextures = false) => {
		root.removeFromParent();
		for (const geometry of geometries) geometry.dispose();
		for (const material of materials) material.dispose();
		if (!keepTextures) {
			for (const texture of textures.values()) texture.dispose();
		}
	};
	for (const { layer, batches } of layers) {
		const byImage = new Map<string, MeshBasicMaterial>();
		for (const [i, batch] of batches.entries()) {
			const image = batch.atlas.image;
			let material = byImage.get(image);
			if (!material) {
				// Foreground tiles paint over the full depth of a gameplay actor.
				material = new MeshBasicMaterial({
					map: textures.get(image),
					color: layer.tint,
					opacity: layer.opacity,
					side: DoubleSide,
					transparent: true,
					depthTest: layer.order <= 0,
					depthWrite: false,
					toneMapped: false,
				});
				material.forceSinglePass = true;
				materials.add(material);
				byImage.set(image, material);
			}
			const geometry = new BufferGeometry();
			geometries.push(geometry);
			geometry.setAttribute('position', new Float32BufferAttribute(batch.position, 3));
			geometry.setAttribute('uv', new Float32BufferAttribute(batch.uv, 2));
			geometry.setIndex(batch.indices);
			const mesh = new Mesh(geometry, material);
			mesh.name = layer.name;
			mesh.renderOrder = layer.order + i / (batches.length + 1);
			mesh.position.z = layer.order * 0.001;
			root.add(mesh);
		}
	}
	return { root, textures, dispose };
}

/** One sampler per used sheet, optionally reusing already-prepared samplers to avoid flicker during tile edits. */
export async function buildTilemapVisual(
	map: LevelTilemap,
	reuseTextures?: ReadonlyMap<string, Texture>
): Promise<TilemapVisual> {
	const layers = map.layers
		.filter((layer) => layer.visible && layer.opacity > 0)
		.map((layer) => ({ layer, batches: layerBatches(map, layer) }));
	const images = new Map<string, string>();
	for (const { layer, batches } of layers) {
		for (const { atlas } of batches) images.set(atlas.image, layer.name);
	}
	const textures = new Map<string, Texture>();
	const newlyCreated: Texture[] = [];
	const missing: Array<[string, string]> = [];
	for (const [url, layer] of images) {
		const cached = reuseTextures?.get(url);
		if (cached) textures.set(url, cached);
		else missing.push([url, layer]);
	}
	if (missing.length === 0) {
		return assembleVisual(layers, textures);
	}
	try {
		const sources = await Promise.all(
			missing.map(async ([url, layer]) => {
				try {
					return [url, await assetManager.loadTexture(url)] as const;
				} catch (cause) {
					throw new Error(map.source + '/' + layer + ': could not load atlas ' + url, { cause });
				}
			})
		);
		for (const [url, source] of sources) {
			const texture = source.clone();
			texture.colorSpace = SRGBColorSpace;
			texture.magFilter = texture.minFilter = NearestFilter;
			texture.wrapS = texture.wrapT = ClampToEdgeWrapping;
			texture.generateMipmaps = false;
			texture.needsUpdate = true;
			textures.set(url, texture);
			newlyCreated.push(texture);
		}
		return assembleVisual(layers, textures);
	} catch (error) {
		for (const texture of newlyCreated) texture.dispose();
		throw error;
	}
}
